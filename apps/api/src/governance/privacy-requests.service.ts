import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type {
  completePrivacyRequestSchema,
  CreatePrivacyRequestInput,
  PrivacyRequestDto,
  PrivacyRequestStatus,
  verifyPrivacyRequestSchema,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import {
  applications,
  applicationStageHistory,
  candidateDocuments,
  candidatePrivacyRecords,
  candidates,
  comments,
  communications,
  interviews,
  jobs,
  jobStages,
  privacyRequestEvents,
  privacyRequests,
  scorecardSubmissions,
  users,
} from '../db/schema';
import { FileStorage } from '../files/storage.service';
import { AnonymizationService } from './anonymization.service';
import { PrivacyService, settingsDto } from './privacy.service';

type VerifyInput = z.infer<typeof verifyPrivacyRequestSchema>;
type CompleteInput = z.infer<typeof completePrivacyRequestSchema>;
type RequestRow = typeof privacyRequests.$inferSelect;

const OPEN: PrivacyRequestStatus[] = ['received', 'verified'];

/**
 * Demandes d'exercice de droits (US-11.2). Chaque étape (réception, vérification
 * d'identité, traitement, refus) laisse une preuve append-only. Le traitement
 * d'un effacement anonymise le candidat, sauf exception documentée (archive
 * probatoire, litige) ; un gel légal bloque l'effacement.
 */
@Injectable()
export class PrivacyRequestsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly privacy: PrivacyService,
    private readonly anonymization: AnonymizationService,
    private readonly storage: FileStorage,
  ) {}

  async list(auth: AuthContext, status: 'open' | 'closed' | undefined): Promise<PrivacyRequestDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(privacyRequests)
        .where(status === 'open' ? inArray(privacyRequests.status, OPEN) : status === 'closed' ? inArray(privacyRequests.status, ['completed', 'rejected']) : undefined)
        .orderBy(asc(privacyRequests.dueAt));
      const out: PrivacyRequestDto[] = [];
      for (const r of rows) out.push(await this.toDto(tx, r));
      return out;
    });
  }

  async get(auth: AuthContext, id: string): Promise<PrivacyRequestDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => this.toDto(tx, await this.load(tx, id)));
  }

  async create(auth: AuthContext, input: CreatePrivacyRequestInput, requestId: string | null): Promise<PrivacyRequestDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (input.candidateId) await this.candidate(tx, input.candidateId);
      const settings = settingsDto(await this.privacy.loadSettings(tx, auth.tenantId));
      const receivedAt = input.receivedAt ? new Date(`${input.receivedAt}T12:00:00Z`) : new Date();
      if (receivedAt.getTime() > Date.now() + 86_400_000) {
        throw new AppError(422, 'VALIDATION_FAILED', 'La date de réception ne peut pas être dans le futur.', { receivedAt: ['Date future'] });
      }
      const id = newId();
      await tx.insert(privacyRequests).values({
        id,
        tenantId: auth.tenantId,
        candidateId: input.candidateId,
        type: input.type,
        requesterName: input.requesterName,
        requesterEmail: input.requesterEmail,
        details: input.details ?? null,
        receivedAt,
        dueAt: new Date(receivedAt.getTime() + settings.requestDueDays * 86_400_000),
        createdBy: auth.userId,
      });
      await this.event(tx, auth, id, 'received', input.details ?? null);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.request.created', resourceType: 'privacy_request', resourceId: id, metadata: { type: input.type }, requestId });
      return this.toDto(tx, await this.load(tx, id));
    });
  }

  /** Vérification d'identité : méthode décrite, candidat rattaché. */
  async verify(auth: AuthContext, id: string, input: VerifyInput, requestId: string | null): Promise<PrivacyRequestDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const req = await this.load(tx, id, true);
      if (req.status !== 'received') throw new AppError(409, 'INVALID_STATE', 'Cette demande a déjà été vérifiée ou clôturée.');
      const candidateId = input.candidateId === undefined ? req.candidateId : input.candidateId;
      if (candidateId) await this.candidate(tx, candidateId);
      await tx
        .update(privacyRequests)
        .set({ status: 'verified', identityMethod: input.method, candidateId, version: req.version + 1, updatedAt: new Date() })
        .where(eq(privacyRequests.id, id));
      await this.event(tx, auth, id, 'verified', input.method);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.request.verified', resourceType: 'privacy_request', resourceId: id, metadata: { linkedCandidate: Boolean(candidateId) }, requestId });
      return this.toDto(tx, await this.load(tx, id));
    });
  }

  async complete(auth: AuthContext, id: string, input: CompleteInput, requestId: string | null): Promise<PrivacyRequestDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const req = await this.load(tx, id, true);
      if (req.status !== 'verified') throw new AppError(409, 'INVALID_STATE', 'Vérifiez l’identité du demandeur avant de traiter la demande.');
      const fail = (message: string) => {
        throw new AppError(422, 'VALIDATION_FAILED', message, { outcome: [message] });
      };
      if (input.outcome === 'anonymize' && req.type !== 'erasure') fail('L’anonymisation ne s’applique qu’à une demande d’effacement.');
      if (input.outcome === 'exception' && req.type !== 'erasure') fail('L’exception documentée ne s’applique qu’à une demande d’effacement.');
      if (req.type === 'erasure' && input.outcome === 'done') fail('Choisissez : anonymiser, ou conserver avec une exception documentée.');
      const needsCandidate = req.type !== 'rectification' && input.outcome !== 'exception';
      if (needsCandidate && !req.candidateId) fail('Rattachez la demande à un candidat pour la traiter.');

      let accessExportKey: string | null = null;
      if (req.type === 'erasure' && input.outcome === 'anonymize') {
        await this.anonymization.anonymize(tx, { tenantId: auth.tenantId, candidateId: req.candidateId!, actorId: auth.userId, reason: `privacy_request:${id}`, requestId });
      } else if (req.type === 'access') {
        accessExportKey = (await this.storage.put(auth.tenantId, Buffer.from(JSON.stringify(await this.accessExport(tx, req.candidateId!), null, 2), 'utf8'))).key;
      } else if (req.type === 'restriction') {
        await tx.update(candidates).set({ restrictedAt: new Date(), updatedAt: new Date() }).where(eq(candidates.id, req.candidateId!));
      } else if (req.type === 'opposition') {
        const [prev] = await tx
          .select()
          .from(candidatePrivacyRecords)
          .where(eq(candidatePrivacyRecords.candidateId, req.candidateId!))
          .orderBy(desc(candidatePrivacyRecords.createdAt))
          .limit(1);
        await tx.insert(candidatePrivacyRecords).values({
          id: newId(),
          tenantId: auth.tenantId,
          candidateId: req.candidateId!,
          applicationId: prev?.applicationId ?? null,
          collectionSource: prev?.collectionSource ?? 'manual',
          infoStatus: prev?.infoStatus ?? 'informed',
          noticeVersion: prev?.noticeVersion ?? null,
          noticeAt: prev?.noticeAt ?? null,
          poolConsent: false,
          createdBy: auth.userId,
        });
        await tx.update(candidates).set({ poolUntil: null, updatedAt: new Date() }).where(eq(candidates.id, req.candidateId!));
      }

      await tx
        .update(privacyRequests)
        .set({
          status: 'completed',
          outcome: input.outcome,
          resolution: input.resolution,
          processorsNotified: input.processorsNotified,
          accessExportKey,
          completedBy: auth.userId,
          completedAt: new Date(),
          version: req.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(privacyRequests.id, id));
      await this.event(tx, auth, id, `completed:${input.outcome}`, input.resolution);
      if (input.processorsNotified) await this.event(tx, auth, id, 'processors_notified', null);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.request.completed', resourceType: 'privacy_request', resourceId: id, metadata: { type: req.type, outcome: input.outcome, processorsNotified: input.processorsNotified }, requestId });
      return this.toDto(tx, await this.load(tx, id));
    });
  }

  async reject(auth: AuthContext, id: string, reason: string, requestId: string | null): Promise<PrivacyRequestDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const req = await this.load(tx, id, true);
      if (!OPEN.includes(req.status)) throw new AppError(409, 'INVALID_STATE', 'Cette demande est déjà clôturée.');
      await tx
        .update(privacyRequests)
        .set({ status: 'rejected', resolution: reason, completedBy: auth.userId, completedAt: new Date(), version: req.version + 1, updatedAt: new Date() })
        .where(eq(privacyRequests.id, id));
      await this.event(tx, auth, id, 'rejected', reason);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.request.rejected', resourceType: 'privacy_request', resourceId: id, metadata: { type: req.type }, requestId });
      return this.toDto(tx, await this.load(tx, id));
    });
  }

  /** Téléchargement de l'export d'accès, tracé. */
  async openAccessExport(auth: AuthContext, id: string, requestId: string | null) {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const req = await this.load(tx, id);
      if (!req.accessExportKey) throw Errors.notFound();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.access_export', resourceType: 'privacy_request', resourceId: id, requestId });
      return { stream: this.storage.read(req.accessExportKey), filename: `acces-donnees-${req.receivedAt.toISOString().slice(0, 10)}.json` };
    });
  }

  /** Toutes les données personnelles du candidat, dans un format lisible (droit d'accès). */
  private async accessExport(tx: Tx, candidateId: string) {
    const [c] = await tx.select().from(candidates).where(eq(candidates.id, candidateId));
    const apps = await tx
      .select({ id: applications.id, job: jobs.title, status: applications.status, appliedAt: applications.appliedAt, closedAt: applications.closedAt, outcomeReason: applications.outcomeReason, stage: jobStages.label })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
      .where(eq(applications.candidateId, candidateId));
    const appIds = apps.map((a) => a.id);
    const none = appIds.length === 0;
    // Requêtes séquentielles : une transaction n'exécute qu'une requête à la fois.
    const history = await (none ? [] : tx.select({ applicationId: applicationStageHistory.applicationId, stage: jobStages.label, at: applicationStageHistory.changedAt, reason: applicationStageHistory.reason }).from(applicationStageHistory).innerJoin(jobStages, eq(jobStages.id, applicationStageHistory.toStageId)).where(inArray(applicationStageHistory.applicationId, appIds)));
    const notes = await (none ? [] : tx.select({ applicationId: comments.applicationId, body: comments.body, at: comments.createdAt }).from(comments).where(and(inArray(comments.applicationId, appIds), isNull(comments.deletedAt))));
    const mails = await (none ? [] : tx.select({ subject: communications.subject, body: communications.body, status: communications.status, at: communications.createdAt }).from(communications).where(inArray(communications.applicationId, appIds)));
    const meetings = await (none ? [] : tx.select({ id: interviews.id, kind: interviews.kind, startAt: interviews.startAt, status: interviews.status }).from(interviews).where(inArray(interviews.applicationId, appIds)));
    const docs = await (tx.select({ filename: candidateDocuments.filename, uploadedAt: candidateDocuments.createdAt }).from(candidateDocuments).where(eq(candidateDocuments.candidateId, candidateId)));
    const privacy = await (tx.select({ source: candidatePrivacyRecords.collectionSource, notice: candidatePrivacyRecords.noticeVersion, poolConsent: candidatePrivacyRecords.poolConsent, at: candidatePrivacyRecords.createdAt }).from(candidatePrivacyRecords).where(eq(candidatePrivacyRecords.candidateId, candidateId)));
    const interviewIds = meetings.map((m) => m.id);
    const evaluations = interviewIds.length
      ? await tx.select({ interviewId: scorecardSubmissions.interviewId, recommendation: scorecardSubmissions.recommendation, answers: scorecardSubmissions.answers, comment: scorecardSubmissions.comment, submittedAt: scorecardSubmissions.submittedAt }).from(scorecardSubmissions).where(and(inArray(scorecardSubmissions.interviewId, interviewIds), eq(scorecardSubmissions.status, 'submitted')))
      : [];
    return {
      generatedAt: new Date().toISOString(),
      profile: { firstName: c!.firstName, lastName: c!.lastName, email: c!.email, phone: c!.phone, headline: c!.headline, city: c!.city, country: c!.country, linkedinUrl: c!.linkedinUrl, createdAt: c!.createdAt },
      applications: apps.map(({ id, ...a }) => ({ ...a, history: history.filter((h) => h.applicationId === id).map(({ applicationId: _a, ...h }) => h), comments: notes.filter((n) => n.applicationId === id).map(({ applicationId: _a, ...n }) => n) })),
      interviews: meetings.map(({ id, ...m }) => ({ ...m, evaluations: evaluations.filter((e) => e.interviewId === id).map(({ interviewId: _i, ...e }) => e) })),
      emails: mails,
      documents: docs,
      privacy,
    };
  }

  private async event(tx: Tx, auth: AuthContext, requestId: string, type: string, note: string | null) {
    await tx.insert(privacyRequestEvents).values({ id: newId(), tenantId: auth.tenantId, requestId, type, note, actorId: auth.userId });
  }

  private async candidate(tx: Tx, id: string) {
    const [c] = await tx.select({ id: candidates.id }).from(candidates).where(and(eq(candidates.id, id), isNull(candidates.mergedIntoId)));
    if (!c) throw new AppError(422, 'VALIDATION_FAILED', 'Candidat introuvable.', { candidateId: ['Candidat introuvable'] });
  }

  private async load(tx: Tx, id: string, forUpdate = false): Promise<RequestRow> {
    const q = tx.select().from(privacyRequests).where(eq(privacyRequests.id, id));
    const [row] = forUpdate ? await q.for('update') : await q;
    if (!row) throw Errors.notFound();
    return row;
  }

  private async toDto(tx: Tx, r: RequestRow): Promise<PrivacyRequestDto> {
    const events = await tx
      .select({ e: privacyRequestEvents, actorName: users.name })
      .from(privacyRequestEvents)
      .leftJoin(users, eq(users.id, privacyRequestEvents.actorId))
      .where(eq(privacyRequestEvents.requestId, r.id))
      .orderBy(asc(privacyRequestEvents.createdAt), asc(privacyRequestEvents.id));
    const [c] = r.candidateId
      ? await tx.select({ id: candidates.id, firstName: candidates.firstName, lastName: candidates.lastName }).from(candidates).where(eq(candidates.id, r.candidateId))
      : [];
    return {
      id: r.id,
      type: r.type,
      status: r.status,
      requesterName: r.requesterName,
      requesterEmail: r.requesterEmail,
      details: r.details,
      candidate: c ? { id: c.id, name: `${c.firstName} ${c.lastName}` } : null,
      receivedAt: r.receivedAt.toISOString(),
      dueAt: r.dueAt.toISOString(),
      overdue: OPEN.includes(r.status) && r.dueAt < new Date(),
      identityMethod: r.identityMethod,
      resolution: r.resolution,
      outcome: r.outcome,
      processorsNotified: r.processorsNotified,
      version: r.version,
      events: events.map(({ e, actorName }) => ({ id: e.id, type: e.type, note: e.note, actor: e.actorId ? { id: e.actorId, name: actorName ?? '—' } : null, createdAt: e.createdAt.toISOString() })),
      accessExportUrl: r.accessExportKey ? `/api/v1/privacy/requests/${r.id}/access-export` : null,
    };
  }
}
