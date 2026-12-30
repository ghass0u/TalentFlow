import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  can,
  DECLINE_TO_WITHDRAWAL,
  EMPLOYMENT_TYPE_LABELS,
  OFFER_DECLINE_REASONS,
  OFFER_WITHDRAW_REASONS,
  OPEN_OFFER_STATUSES,
  SALARY_PERIOD_LABELS,
  zonedTimeToUtc,
  type ApplicationOffersDto,
  type OfferApprovalInput,
  type OfferDeclineReason,
  type OfferDto,
  type OfferEventDto,
  type OfferOutcomeInput,
  type OfferSendChannel,
  type OfferSendInput,
  type OfferStatus,
  type OfferTermsDto,
  type OfferTermsInput,
  type OfferWithdrawInput,
  type UpdateOfferInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { makeTextPdf } from '../copilot/text-pdf';
import { DbService, isUniqueViolation, type Tx } from '../db/db.service';
import { applications, candidates, jobStages, jobs, offerEvents, offers, offerVersions, tenants, users } from '../db/schema';
import { FileStorage } from '../files/storage.service';
import { NotificationsService } from '../governance/notifications.service';
import { PipelineService } from '../recruiting/pipeline.service';
import { RecruitingAccess } from '../recruiting/access';

type OfferRow = typeof offers.$inferSelect;
type JobRow = typeof jobs.$inferSelect;

/** Libellés des champs, pour décrire ce qui change d'une version à l'autre. */
const TERM_LABELS: Record<keyof OfferTermsDto, string> = {
  salaryAmount: 'Rémunération',
  currency: 'Devise',
  salaryPeriod: 'Périodicité',
  variableAmount: 'Variable',
  contractType: 'Type de contrat',
  startDate: 'Date de début',
  validUntil: 'Date limite de réponse',
  location: 'Lieu',
  benefits: 'Avantages',
  note: 'Note interne',
};

const EVENT_LABELS: Record<string, string> = {
  created: 'Proposition créée',
  revised: 'Conditions modifiées',
  submitted: 'Soumise à validation',
  approved: 'Validée',
  changes_requested: 'Modifications demandées',
  sent: 'Envoyée au candidat',
  accepted: 'Acceptée par le candidat',
  declined: 'Refusée par le candidat',
  withdrawn: 'Retirée',
  expired: 'Expirée (date limite dépassée)',
};

const EDITABLE: readonly OfferStatus[] = ['draft', 'pending_approval', 'approved', 'sent'];

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
const frDate = (iso: string) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

function normalizeTerms(t: OfferTermsInput): OfferTermsDto {
  return {
    salaryAmount: t.salaryAmount,
    currency: t.currency,
    salaryPeriod: t.salaryPeriod,
    variableAmount: t.variableAmount ?? null,
    contractType: t.contractType,
    startDate: t.startDate,
    validUntil: t.validUntil,
    location: t.location ?? null,
    benefits: t.benefits ?? null,
    note: t.note ?? null,
  };
}

/** Document remis au candidat (texte, sans note interne). Utilisé aussi par le seed de démo. */
export function buildOfferPdf(
  ctx: { org: string; first: string; last: string; jobTitle: string; jobLocation: string | null },
  terms: OfferTermsDto,
  number: number,
  at = new Date(),
): Buffer {
  return makeTextPdf([
    [
      `${ctx.org} - Proposition d'embauche`,
      `Version ${number} - établie le ${new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long' }).format(at)}`,
      '',
      `Destinataire : ${ctx.first} ${ctx.last}`,
      `Poste : ${ctx.jobTitle}`,
      `Type de contrat : ${EMPLOYMENT_TYPE_LABELS[terms.contractType]}`,
      `Lieu : ${terms.location ?? ctx.jobLocation ?? 'à préciser'}`,
      `Date de début : ${frDate(terms.startDate)}`,
      '',
      `Rémunération : ${money(terms.salaryAmount, terms.currency)} ${SALARY_PERIOD_LABELS[terms.salaryPeriod]}`,
      ...(terms.variableAmount != null ? [`Variable : ${money(terms.variableAmount, terms.currency)} ${SALARY_PERIOD_LABELS[terms.salaryPeriod]}`] : []),
      ...(terms.benefits ? ['', 'Avantages :', ...terms.benefits.split('\n')] : []),
      '',
      `Cette proposition est valable jusqu'au ${frDate(terms.validUntil)}.`,
      'Elle ne vaut pas contrat de travail : celui-ci sera établi après votre acceptation.',
    ],
  ]);
}

const invalidStatus = (status: OfferStatus, action: string) =>
  new AppError(409, 'INVALID_OFFER_STATUS', `Action « ${action} » impossible sur une proposition au statut actuel.`, undefined, { status });

/**
 * Propositions d'embauche (US-13.1). Règles :
 * - création par Admin / Recruteur, sur une candidature active à l'étape « Offre » ;
 * - rémunération visible seulement par Admin, Recruteur et Hiring Manager responsable de l'offre ;
 * - validation par ce Hiring Manager ou un Admin, jamais par l'auteur des conditions ;
 * - toute modification des conditions crée une version (et son document) ; après
 *   validation ou envoi, elle repasse en brouillon ;
 * - l'issue (acceptée / refusée) est enregistrée par une personne et met la
 *   candidature à jour dans la même transaction (Embauché·e / Retirée).
 */
@Injectable()
export class OffersService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly storage: FileStorage,
    private readonly notifications: NotificationsService,
    private readonly pipeline: PipelineService,
  ) {}

  // ─── Accès ────────────────────────────────────────────────────────────────

  /** Rémunération : Admin, Recruteur, ou Hiring Manager responsable (pas les membres d'équipe). */
  private seesOffers(auth: AuthContext, job: JobRow): boolean {
    return this.access.isTenantWide(auth) || (auth.role === 'hiring_manager' && job.hiringManagerId === auth.userId);
  }

  private async load(tx: Tx, auth: AuthContext, offerId: string, opts: { forUpdate?: boolean } = {}) {
    const query = tx.select({ offer: offers, job: jobs }).from(offers).innerJoin(jobs, eq(jobs.id, offers.jobId)).where(eq(offers.id, offerId));
    const [row] = opts.forUpdate ? await query.for('update', { of: offers }) : await query;
    if (!row || !this.seesOffers(auth, row.job)) throw Errors.notFound();
    // La candidature doit rester dans le scope (archivage compris).
    await this.access.getApplication(tx, auth, row.offer.applicationId);
    return row;
  }

  private checkVersion(offer: OfferRow, expected: number) {
    if (offer.version !== expected) throw Errors.conflict({ version: offer.version, status: offer.status });
  }

  private canApprove(auth: AuthContext, offer: OfferRow, job: JobRow, authorIds: (string | null)[]): boolean {
    if (!can(auth.role, 'offers.approve')) return false;
    if (authorIds.includes(auth.userId)) return false;
    return auth.role === 'admin' || job.hiringManagerId === auth.userId;
  }

  // ─── Lecture ──────────────────────────────────────────────────────────────

  async forApplication(auth: AuthContext, applicationId: string): Promise<ApplicationOffersDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { application, job } = await this.access.getApplication(tx, auth, applicationId);
      if (!this.seesOffers(auth, job)) throw Errors.notFound();
      const rows = await tx.select({ id: offers.id }).from(offers).where(eq(offers.applicationId, applicationId)).orderBy(desc(offers.createdAt));
      const list = await Promise.all(rows.map((r) => this.dto(tx, auth, r.id)));
      const [stage] = await tx.select({ category: jobStages.category }).from(jobStages).where(eq(jobStages.id, application.currentStageId));
      let blocker: string | null = null;
      if (!can(auth.role, 'offers.manage')) blocker = 'Seuls l’Admin et le Recruteur créent une proposition.';
      else if (application.status !== 'active') blocker = 'La candidature n’est plus en cours.';
      else if (stage?.category !== 'offer') blocker = 'Déplacez d’abord la candidature à l’étape « Offre ».';
      else if (list.some((o) => OPEN_OFFER_STATUSES.includes(o.status))) blocker = 'Une proposition est déjà en cours pour cette candidature.';
      return { canCreate: blocker === null, blocker, offers: list };
    });
  }

  async get(auth: AuthContext, offerId: string): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.load(tx, auth, offerId);
      return this.dto(tx, auth, offerId);
    });
  }

  // ─── Création et versions ─────────────────────────────────────────────────

  async create(auth: AuthContext, applicationId: string, input: OfferTermsInput, requestId: string | null): Promise<OfferDto> {
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        const { application, job } = await this.access.getApplication(tx, auth, applicationId, { forUpdate: true });
        if (application.status !== 'active') throw new AppError(409, 'APPLICATION_CLOSED', 'La candidature n’est plus en cours.');
        const [stage] = await tx.select({ category: jobStages.category }).from(jobStages).where(eq(jobStages.id, application.currentStageId));
        if (stage?.category !== 'offer') {
          throw new AppError(409, 'NOT_AT_OFFER_STAGE', 'Déplacez d’abord la candidature à l’étape « Offre ».');
        }
        const id = newId();
        const now = new Date();
        await tx.insert(offers).values({
          id,
          tenantId: auth.tenantId,
          applicationId,
          jobId: job.id,
          candidateId: application.candidateId,
          createdBy: auth.userId,
          createdAt: now,
          updatedAt: now,
        });
        await this.addVersion(tx, auth, id, 1, normalizeTerms(input), []);
        await this.event(tx, auth, id, 'created', 1);
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'offer.created',
          resourceType: 'offer',
          resourceId: id,
          metadata: { applicationId, jobId: job.id, version: 1 },
          requestId,
        });
        return this.dto(tx, auth, id);
      });
    } catch (err) {
      if (isUniqueViolation(err, 'offers_open_uq')) {
        throw new AppError(409, 'OFFER_ALREADY_OPEN', 'Une proposition est déjà en cours pour cette candidature.');
      }
      throw err;
    }
  }

  async update(auth: AuthContext, offerId: string, input: UpdateOfferInput, requestId: string | null): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer } = await this.load(tx, auth, offerId, { forUpdate: true });
      this.checkVersion(offer, input.expectedVersion);
      if (!EDITABLE.includes(offer.status)) throw invalidStatus(offer.status, 'modifier');
      const current = await this.version(tx, offerId, offer.currentVersion);
      const next = normalizeTerms(input.terms);
      const changes = (Object.keys(TERM_LABELS) as (keyof OfferTermsDto)[]).filter((k) => (current.terms as unknown as OfferTermsDto)[k] !== next[k]);
      if (changes.length === 0) return this.dto(tx, auth, offerId);
      const number = offer.currentVersion + 1;
      await this.addVersion(tx, auth, offerId, number, next, changes);
      // Conditions changées après validation ou envoi : nouvelle validation et nouvel envoi requis.
      const resets = offer.status === 'approved' || offer.status === 'sent' || offer.status === 'pending_approval';
      await tx
        .update(offers)
        .set({
          currentVersion: number,
          version: offer.version + 1,
          updatedAt: new Date(),
          ...(resets ? { status: 'draft' as const, approvedBy: null, approvedAt: null } : {}),
        })
        .where(eq(offers.id, offerId));
      await this.event(tx, auth, offerId, 'revised', number, resets ? `Repassée en brouillon (était « ${offer.status} »).` : null);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'offer.updated',
        resourceType: 'offer',
        resourceId: offerId,
        metadata: { version: number, changes, previousStatus: offer.status },
        requestId,
      });
      return this.dto(tx, auth, offerId);
    });
  }

  // ─── Validation ───────────────────────────────────────────────────────────

  async submit(auth: AuthContext, offerId: string, expectedVersion: number, requestId: string | null): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer, job } = await this.load(tx, auth, offerId, { forUpdate: true });
      this.checkVersion(offer, expectedVersion);
      if (offer.status !== 'draft') throw invalidStatus(offer.status, 'soumettre');
      await this.setStatus(tx, offer, 'pending_approval');
      await this.event(tx, auth, offerId, 'submitted', offer.currentVersion);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'offer.submitted',
        resourceType: 'offer',
        resourceId: offerId,
        metadata: { version: offer.currentVersion },
        requestId,
      });
      const approvers = await this.approvers(tx, auth.tenantId, job, await this.authors(tx, offer));
      for (const userId of approvers) {
        await this.notifications.create(tx, {
          tenantId: auth.tenantId,
          userId,
          type: 'offer.approval_requested',
          title: `Proposition d’embauche à valider : ${job.title}`,
          body: 'Les conditions sont consultables depuis la candidature.',
          link: `/app/applications/${offer.applicationId}?tab=offer`,
          dedupeKey: `offer-approval:${offerId}:${offer.currentVersion}:${userId}`,
        });
      }
      return this.dto(tx, auth, offerId);
    });
  }

  async decide(auth: AuthContext, offerId: string, input: OfferApprovalInput, requestId: string | null): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer, job } = await this.load(tx, auth, offerId, { forUpdate: true });
      this.checkVersion(offer, input.expectedVersion);
      if (offer.status !== 'pending_approval') throw invalidStatus(offer.status, 'valider');
      if (!this.canApprove(auth, offer, job, await this.authors(tx, offer))) {
        throw new AppError(403, 'NOT_APPROVER', 'La validation revient au Hiring Manager de l’offre ou à un Admin, autre que l’auteur des conditions.');
      }
      const approve = input.decision === 'approve';
      const now = new Date();
      await tx
        .update(offers)
        .set({ status: approve ? 'approved' : 'draft', approvedBy: approve ? auth.userId : null, approvedAt: approve ? now : null, version: offer.version + 1, updatedAt: now })
        .where(eq(offers.id, offerId));
      await this.event(tx, auth, offerId, approve ? 'approved' : 'changes_requested', offer.currentVersion, input.comment ?? null);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: approve ? 'offer.approved' : 'offer.changes_requested',
        resourceType: 'offer',
        resourceId: offerId,
        metadata: { version: offer.currentVersion },
        requestId,
      });
      if (offer.createdBy) {
        await this.notifications.create(tx, {
          tenantId: auth.tenantId,
          userId: offer.createdBy,
          type: approve ? 'offer.approved' : 'offer.changes_requested',
          title: approve ? `Proposition validée : ${job.title}` : `Modifications demandées sur la proposition : ${job.title}`,
          body: approve ? 'Vous pouvez l’envoyer au candidat.' : null,
          link: `/app/applications/${offer.applicationId}?tab=offer`,
          dedupeKey: `offer-decision:${offerId}:${offer.version + 1}`,
        });
      }
      return this.dto(tx, auth, offerId);
    });
  }

  // ─── Envoi et issue ───────────────────────────────────────────────────────

  async send(auth: AuthContext, offerId: string, input: OfferSendInput, requestId: string | null): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer } = await this.load(tx, auth, offerId, { forUpdate: true });
      this.checkVersion(offer, input.expectedVersion);
      if (offer.status !== 'approved') throw invalidStatus(offer.status, 'envoyer');
      const tz = await this.timezone(tx, auth.tenantId);
      const sentAt = this.dateToInstant(input.sentOn, tz, 'sentOn');
      const now = new Date();
      await tx
        .update(offers)
        .set({ status: 'sent', sentAt, sentChannel: input.channel, sentVersion: offer.currentVersion, version: offer.version + 1, updatedAt: now })
        .where(eq(offers.id, offerId));
      await this.event(tx, auth, offerId, 'sent', offer.currentVersion, null, sentAt);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'offer.sent',
        resourceType: 'offer',
        resourceId: offerId,
        metadata: { version: offer.currentVersion, channel: input.channel },
        requestId,
      });
      return this.dto(tx, auth, offerId);
    });
  }

  async outcome(auth: AuthContext, offerId: string, input: OfferOutcomeInput, requestId: string | null): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer, job } = await this.load(tx, auth, offerId, { forUpdate: true });
      this.checkVersion(offer, input.expectedVersion);
      if (offer.status !== 'sent') throw invalidStatus(offer.status, 'enregistrer la réponse');
      const tz = await this.timezone(tx, auth.tenantId);
      const decidedAt = this.dateToInstant(input.decidedOn, tz, 'decidedOn');
      if (offer.sentAt && decidedAt < new Date(offer.sentAt.getTime() - 86_400_000)) {
        throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', { decidedOn: ['Date antérieure à l’envoi'] });
      }
      const accepted = input.outcome === 'accepted';
      const reason = accepted ? null : (input.declineReason as OfferDeclineReason);

      // Candidature mise à jour par la même transaction : historique et résultat cohérents.
      const [application] = await tx.select().from(applications).where(eq(applications.id, offer.applicationId));
      const [target] = await tx
        .select({ id: jobStages.id })
        .from(jobStages)
        .where(and(eq(jobStages.jobId, job.id), eq(jobStages.category, accepted ? 'hired' : 'withdrawn'), eq(jobStages.isActive, true)))
        .orderBy(asc(jobStages.position))
        .limit(1);
      if (!application || !target) throw new AppError(409, 'PIPELINE_INCOMPLETE', 'Le pipeline de l’offre n’a pas d’étape pour enregistrer cette issue.');
      if (application.status !== 'active') {
        throw new AppError(409, 'APPLICATION_CLOSED', 'La candidature n’est plus en cours : rouvrez-la avant d’enregistrer la réponse.');
      }
      await this.pipeline.transitionInTx(
        tx,
        auth,
        offer.applicationId,
        {
          toStageId: target.id,
          expectedVersion: application.version,
          reason: accepted ? undefined : DECLINE_TO_WITHDRAWAL[reason!],
          comment: accepted ? 'Proposition d’embauche acceptée' : `Proposition refusée : ${OFFER_DECLINE_REASONS[reason!]}`,
        },
        { fromOffer: true },
      );
      const now = new Date();
      await tx
        .update(offers)
        .set({ status: accepted ? 'accepted' : 'declined', decidedAt, declineReason: reason, version: offer.version + 1, updatedAt: now })
        .where(eq(offers.id, offerId));
      await this.event(tx, auth, offerId, accepted ? 'accepted' : 'declined', offer.currentVersion, input.comment ?? null, decidedAt);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: accepted ? 'offer.accepted' : 'offer.declined',
        resourceType: 'offer',
        resourceId: offerId,
        metadata: { version: offer.currentVersion, applicationId: offer.applicationId, ...(reason ? { reason } : {}) },
        requestId,
      });
      if (accepted) await this.notifyIfFilled(tx, auth.tenantId, job);
      return this.dto(tx, auth, offerId);
    });
  }

  async withdraw(auth: AuthContext, offerId: string, input: OfferWithdrawInput, requestId: string | null): Promise<OfferDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer } = await this.load(tx, auth, offerId, { forUpdate: true });
      this.checkVersion(offer, input.expectedVersion);
      if (!OPEN_OFFER_STATUSES.includes(offer.status)) throw invalidStatus(offer.status, 'retirer');
      await tx
        .update(offers)
        .set({ status: 'withdrawn', withdrawReason: input.reason, decidedAt: new Date(), version: offer.version + 1, updatedAt: new Date() })
        .where(eq(offers.id, offerId));
      const label = OFFER_WITHDRAW_REASONS[input.reason as keyof typeof OFFER_WITHDRAW_REASONS];
      await this.event(tx, auth, offerId, 'withdrawn', offer.currentVersion, input.comment ? `${label} — ${input.comment}` : label);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'offer.withdrawn',
        resourceType: 'offer',
        resourceId: offerId,
        metadata: { version: offer.currentVersion, reason: input.reason, previousStatus: offer.status },
        requestId,
      });
      return this.dto(tx, auth, offerId);
    });
  }

  /**
   * Tâche planifiée : une offre envoyée dont la date limite de réponse est passée
   * devient « Expirée ». La candidature reste à l'étape « Offre » : la suite
   * (nouvelle proposition, retrait) est décidée par une personne.
   */
  async expire(now = new Date()): Promise<number> {
    const due = await this.db.system.execute<{ id: string; tenant_id: string }>(sql`
      SELECT o.id, o.tenant_id FROM offers o
      JOIN offer_versions v ON v.offer_id = o.id AND v.number = o.current_version
      JOIN tenants t ON t.id = o.tenant_id
      WHERE o.status = 'sent'
        AND (v.terms->>'validUntil')::date < (${now.toISOString()}::timestamptz AT TIME ZONE t.timezone)::date
      LIMIT 200`);
    let count = 0;
    for (const row of due.rows) {
      const done = await this.db.withTenant(row.tenant_id, async (tx) => {
        const [offer] = await tx.select().from(offers).where(and(eq(offers.id, row.id), eq(offers.status, 'sent'))).for('update');
        if (!offer) return false;
        await tx.update(offers).set({ status: 'expired', decidedAt: now, version: offer.version + 1, updatedAt: now }).where(eq(offers.id, offer.id));
        await tx.insert(offerEvents).values({ id: newId(), tenantId: row.tenant_id, offerId: offer.id, type: 'expired', version: offer.currentVersion, actorId: null, createdAt: now });
        await this.audit.record(tx, { tenantId: row.tenant_id, actorId: null, action: 'offer.expired', resourceType: 'offer', resourceId: offer.id, metadata: { version: offer.currentVersion } });
        const [job] = await tx.select({ title: jobs.title }).from(jobs).where(eq(jobs.id, offer.jobId));
        if (offer.createdBy) {
          await this.notifications.create(tx, {
            tenantId: row.tenant_id,
            userId: offer.createdBy,
            type: 'offer.expired',
            title: `Proposition expirée sans réponse : ${job?.title ?? 'offre'}`,
            body: 'La date limite de réponse est passée. Vous pouvez faire une nouvelle proposition ou clore la candidature.',
            link: `/app/applications/${offer.applicationId}?tab=offer`,
            dedupeKey: `offer-expired:${offer.id}`,
          });
        }
        return true;
      });
      if (done) count++;
    }
    return count;
  }

  // ─── Document ─────────────────────────────────────────────────────────────

  async document(auth: AuthContext, offerId: string, number: number, requestId: string | null): Promise<{ buffer: Buffer; filename: string }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { offer } = await this.load(tx, auth, offerId);
      const v = await this.version(tx, offerId, number).catch(() => {
        throw Errors.notFound();
      });
      if (!v.documentKey) throw Errors.notFound();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'offer.document_downloaded',
        resourceType: 'offer',
        resourceId: offer.id,
        metadata: { version: number },
        requestId,
      });
      return { buffer: await this.storage.readBuffer(v.documentKey), filename: `proposition-embauche-v${number}.pdf` };
    });
  }

  // ─── Interne ──────────────────────────────────────────────────────────────

  private async addVersion(tx: Tx, auth: AuthContext, offerId: string, number: number, terms: OfferTermsDto, changes: string[]) {
    const [ctx] = await tx
      .select({ jobTitle: jobs.title, first: candidates.firstName, last: candidates.lastName, org: tenants.name, jobLocation: jobs.location })
      .from(offers)
      .innerJoin(jobs, eq(jobs.id, offers.jobId))
      .innerJoin(candidates, eq(candidates.id, offers.candidateId))
      .innerJoin(tenants, eq(tenants.id, offers.tenantId))
      .where(eq(offers.id, offerId));
    const pdf = buildOfferPdf(ctx!, terms, number);
    const { key, checksum } = await this.storage.put(auth.tenantId, pdf);
    await tx.insert(offerVersions).values({
      id: newId(),
      tenantId: auth.tenantId,
      offerId,
      number,
      terms: terms as unknown as Record<string, unknown>,
      changes: changes.map((c) => TERM_LABELS[c as keyof OfferTermsDto] ?? c),
      documentKey: key,
      documentChecksum: checksum,
      createdBy: auth.userId,
    });
  }

  private async version(tx: Tx, offerId: string, number: number) {
    const [v] = await tx.select().from(offerVersions).where(and(eq(offerVersions.offerId, offerId), eq(offerVersions.number, number)));
    if (!v) throw new Error(`Version ${number} introuvable`);
    return v;
  }

  /** Auteurs des conditions courantes : créateur de l'offre et auteur de la version. */
  private async authors(tx: Tx, offer: OfferRow): Promise<(string | null)[]> {
    const v = await this.version(tx, offer.id, offer.currentVersion);
    return [offer.createdBy, v.createdBy];
  }

  private async approvers(tx: Tx, tenantId: string, job: JobRow, authors: (string | null)[]): Promise<string[]> {
    const admins = await this.notifications.admins(tx, tenantId);
    const ids = new Set<string>([...(job.hiringManagerId ? [job.hiringManagerId] : []), ...admins]);
    for (const a of authors) if (a) ids.delete(a);
    return [...ids];
  }

  private async event(tx: Tx, auth: AuthContext, offerId: string, type: string, version: number, comment: string | null = null, at = new Date()) {
    await tx.insert(offerEvents).values({ id: newId(), tenantId: auth.tenantId, offerId, type, version, actorId: auth.userId, comment, createdAt: at });
  }

  private async setStatus(tx: Tx, offer: OfferRow, status: OfferStatus) {
    await tx.update(offers).set({ status, version: offer.version + 1, updatedAt: new Date() }).where(eq(offers.id, offer.id));
  }

  private async timezone(tx: Tx, tenantId: string): Promise<string> {
    const [t] = await tx.select({ tz: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.tz ?? 'Europe/Paris';
  }

  /** Date saisie (jour local) → instant : maintenant si c'est aujourd'hui, sinon midi local. Jamais dans le futur. */
  private dateToInstant(date: string, tz: string, field: string): Date {
    const now = new Date();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
    if (date > today) throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', { [field]: ['Date dans le futur'] });
    if (date === today) return now;
    return zonedTimeToUtc(date, '12:00', tz) ?? now;
  }

  private async notifyIfFilled(tx: Tx, tenantId: string, job: JobRow) {
    const [{ hired }] = (await tx
      .select({ hired: sql<number>`count(*)::int` })
      .from(applications)
      .where(and(eq(applications.jobId, job.id), eq(applications.status, 'hired')))) as [{ hired: number }];
    if (hired < job.openings || job.status === 'closed') return;
    const target = job.ownerId ?? job.createdBy;
    if (!target) return;
    await this.notifications.create(tx, {
      tenantId,
      userId: target,
      type: 'job.filled',
      title: `Tous les postes sont pourvus : ${job.title}`,
      body: `${hired} embauche(s) pour ${job.openings} poste(s). Vous pouvez clôturer le recrutement et répondre aux autres candidatures.`,
      link: `/app/jobs/${job.id}`,
      dedupeKey: `job-filled:${job.id}:${hired}`,
    });
  }

  async dto(tx: Tx, auth: AuthContext, offerId: string): Promise<OfferDto> {
    const [row] = await tx
      .select({ offer: offers, job: jobs, first: candidates.firstName, last: candidates.lastName })
      .from(offers)
      .innerJoin(jobs, eq(jobs.id, offers.jobId))
      .innerJoin(candidates, eq(candidates.id, offers.candidateId))
      .where(eq(offers.id, offerId));
    if (!row) throw Errors.notFound();
    const { offer, job } = row;
    const versions = await tx.select().from(offerVersions).where(eq(offerVersions.offerId, offerId)).orderBy(asc(offerVersions.number));
    const events = await tx
      .select({ e: offerEvents, actorName: users.name })
      .from(offerEvents)
      .leftJoin(users, eq(users.id, offerEvents.actorId))
      .where(eq(offerEvents.offerId, offerId))
      .orderBy(desc(offerEvents.createdAt), desc(offerEvents.id));
    const toVersion = (v: (typeof versions)[number]) => ({
      number: v.number,
      terms: v.terms as unknown as OfferTermsDto,
      createdAt: v.createdAt.toISOString(),
      createdBy: v.createdBy,
      changes: v.changes,
      documentName: `proposition-embauche-v${v.number}.pdf`,
    });
    const current = versions.find((v) => v.number === offer.currentVersion)!;
    const manage = can(auth.role, 'offers.manage');
    const approver = await (async () => {
      if (offer.status !== 'pending_approval') return false;
      return this.canApprove(auth, offer, job, [offer.createdBy, current.createdBy]);
    })();
    const approverIds = await this.approvers(tx, auth.tenantId, job, [offer.createdBy, current.createdBy]);
    const open = OPEN_OFFER_STATUSES.includes(offer.status);
    return {
      id: offer.id,
      applicationId: offer.applicationId,
      jobId: offer.jobId,
      jobTitle: job.title,
      candidateName: `${row.first} ${row.last}`,
      status: offer.status,
      version: offer.version,
      current: toVersion(current),
      versions: versions.map(toVersion),
      approverIds,
      approvedBy: offer.approvedBy,
      approvedAt: offer.approvedAt?.toISOString() ?? null,
      sentAt: offer.sentAt?.toISOString() ?? null,
      sentChannel: (offer.sentChannel as OfferSendChannel | null) ?? null,
      sentVersion: offer.sentVersion,
      decidedAt: offer.decidedAt?.toISOString() ?? null,
      declineReason: (offer.declineReason as OfferDeclineReason | null) ?? null,
      withdrawReason: offer.withdrawReason,
      createdBy: offer.createdBy,
      createdAt: offer.createdAt.toISOString(),
      updatedAt: offer.updatedAt.toISOString(),
      events: events.map(
        ({ e, actorName }): OfferEventDto => ({
          id: e.id,
          type: e.type,
          label: EVENT_LABELS[e.type] ?? e.type,
          actorName,
          comment: e.comment,
          version: e.version,
          at: e.createdAt.toISOString(),
        }),
      ),
      can: {
        edit: manage && EDITABLE.includes(offer.status),
        submit: manage && offer.status === 'draft',
        approve: approver,
        send: manage && offer.status === 'approved',
        record: manage && offer.status === 'sent',
        withdraw: manage && open,
      },
    };
  }

  /** Offres en cours d'une offre d'emploi (clôture). */
  async openOffersForJob(tx: Tx, jobId: string) {
    return tx
      .select({ id: offers.id, applicationId: offers.applicationId, status: offers.status })
      .from(offers)
      .where(and(eq(offers.jobId, jobId), inArray(offers.status, [...OPEN_OFFER_STATUSES])));
  }
}

