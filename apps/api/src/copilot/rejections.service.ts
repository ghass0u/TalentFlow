import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  DRAFT_REASON_INFO,
  type ChangeDraftReasonInput,
  type CreateRejectionDraftInput,
  type DraftReason,
  type RejectionDraftDto,
  type UpdateRejectionDraftInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { interviews, rejectionDrafts, scorecardSubmissions, users } from '../db/schema';
import { EmailsService } from '../collaboration/emails.service';
import { currentScorecardTemplate } from '../collaboration/defaults';
import { RecruitingAccess } from '../recruiting/access';
import { CopilotService, providerCriteria } from './copilot.service';
import { OutputBlocked, OutputInvalid, validateDraft } from './gateway';
import { AI_PROVIDER, modelLabel, type AiProvider } from './provider';

type Draft = typeof rejectionDrafts.$inferSelect;
const OPEN = ['draft', 'needs_revision', 'approved'] as const;

/**
 * Brouillons de refus (Module C). La décision et le motif sont humains : l'IA ne
 * fait que proposer une formulation. Approbation et envoi sont deux actions
 * distinctes, toutes deux explicites et journalisées.
 */
@Injectable()
export class RejectionsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly emails: EmailsService,
    private readonly copilot: CopilotService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
  ) {}

  /** Motif vérifié : critère existant, et pour les motifs « non démontré », un point réellement évalué en entretien. */
  private async checkReason(tx: Tx, tenantId: string, applicationId: string, jobId: string, input: { reason: DraftReason; criterionKey?: string | null }) {
    const info = DRAFT_REASON_INFO[input.reason];
    if (!info.needsCriterion) return null;
    const template = await currentScorecardTemplate(tx, tenantId, jobId);
    const criterion = providerCriteria(template.criteria).find((c) => c.key === input.criterionKey);
    if (!criterion) throw new AppError(422, 'VALIDATION_FAILED', 'Critère inconnu pour cette offre.', { criterionKey: ['Critère introuvable'] });
    // Un élément non trouvé dans le CV ne suffit jamais à fonder un refus (spec §5.3).
    const submitted = await tx
      .select({ answers: scorecardSubmissions.answers })
      .from(scorecardSubmissions)
      .innerJoin(interviews, eq(interviews.id, scorecardSubmissions.interviewId))
      .where(and(eq(interviews.applicationId, applicationId), eq(scorecardSubmissions.status, 'submitted')));
    const evaluated = submitted.some((s) => !!(s.answers as Record<string, { level: string | null }>)[criterion.key]?.level);
    if (!evaluated) {
      throw new AppError(
        422,
        'REASON_NOT_EVIDENCED',
        'Ce motif suppose que le point a été évalué pendant le processus (évaluation d’entretien soumise). Un élément non trouvé dans le CV ne suffit pas : choisissez un autre motif ou la réponse générique.',
        { reason: ['Aucune évaluation soumise ne porte sur ce critère'] },
      );
    }
    return criterion.label;
  }

  private async generateText(input: { reason: DraftReason; criterionLabel: string | null; detail: string | null; detailedFeedback: boolean; language: 'fr' | 'en' }, tx: Tx, tenantId: string, actorId: string, applicationId: string) {
    const model = this.copilot.model;
    if (!model) throw new AppError(503, 'AI_MODEL_NOT_APPROVED', 'La version du modèle n’est pas approuvée.');
    try {
      const raw = await this.provider.rejectionDraft({ promptVersion: model.promptVersions.rejection, ...input });
      return { ...validateDraft(raw), model };
    } catch (err) {
      if (err instanceof OutputBlocked) {
        await this.audit.record(tx, { tenantId, actorId, action: 'ai.output.blocked', resourceType: 'rejection_draft', resourceId: null, metadata: { applicationId, reason: err.code } });
        throw new AppError(422, 'AI_OUTPUT_BLOCKED', 'La proposition contenait un contenu non conforme : elle a été bloquée. Rédigez le message manuellement ou réessayez.');
      }
      if (err instanceof OutputInvalid) throw new AppError(502, 'AI_OUTPUT_INVALID', 'La proposition du modèle était invalide. Réessayez.');
      throw new AppError(503, 'AI_PROVIDER_ERROR', 'Le service de rédaction est indisponible. Réessayez plus tard.');
    }
  }

  private async rejectedApplication(tx: Tx, auth: AuthContext, applicationId: string) {
    const row = await this.access.getApplication(tx, auth, applicationId, { forUpdate: true });
    if (row.application.status !== 'rejected') {
      throw new AppError(409, 'AI_NOT_REJECTED', 'La décision de ne pas poursuivre doit d’abord être prise dans le pipeline, par une personne habilitée.');
    }
    return row;
  }

  async create(auth: AuthContext, applicationId: string, input: CreateRejectionDraftInput, requestId: string | null): Promise<RejectionDraftDto> {
    const id = await this.db.withTenant(auth.tenantId, async (tx) => {
      const { job } = await this.rejectedApplication(tx, auth, applicationId);
      const settings = await this.copilot.loadSettings(tx, auth.tenantId);
      if (!settings?.enabled) throw new AppError(409, 'AI_DISABLED', 'Le Copilot n’est pas activé pour cet espace.');
      const existing = await tx
        .select({ id: rejectionDrafts.id, status: rejectionDrafts.status })
        .from(rejectionDrafts)
        .where(and(eq(rejectionDrafts.applicationId, applicationId), inArray(rejectionDrafts.status, ['draft', 'needs_revision', 'approved', 'sent'])));
      if (existing.some((d) => d.status === 'sent')) throw new AppError(409, 'ALREADY_INFORMED', 'Un message de refus a déjà été envoyé à cette personne.');
      if (existing.length > 0) throw new AppError(409, 'DRAFT_EXISTS', 'Un brouillon est déjà en cours pour cette candidature.');
      const criterionLabel = await this.checkReason(tx, auth.tenantId, applicationId, job.id, input);
      const text = await this.generateText(
        { reason: input.reason, criterionLabel, detail: input.detail ?? null, detailedFeedback: input.detailedFeedback, language: input.language },
        tx,
        auth.tenantId,
        auth.userId,
        applicationId,
      );
      const draftId = newId();
      const now = new Date();
      await tx.insert(rejectionDrafts).values({
        id: draftId,
        tenantId: auth.tenantId,
        applicationId,
        reason: input.reason,
        criterionKey: DRAFT_REASON_INFO[input.reason].needsCriterion ? (input.criterionKey ?? null) : null,
        detail: input.reason === 'other' ? (input.detail ?? null) : null,
        detailedFeedback: input.detailedFeedback,
        language: input.language,
        subject: text.subject,
        body: text.body,
        generatedReason: reasonSignature(input),
        modelVersion: modelLabel(text.model),
        promptVersion: text.model.promptVersions.rejection,
        generatedBy: auth.userId,
        reasonConfirmedBy: auth.userId,
        reasonConfirmedAt: now,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.rejection.drafted',
        resourceType: 'rejection_draft',
        resourceId: draftId,
        metadata: { applicationId, reason: input.reason, criterionKey: input.criterionKey ?? null, detailedFeedback: input.detailedFeedback, modelVersion: modelLabel(text.model) },
        requestId,
      });
      return draftId;
    });
    return this.get(auth, id);
  }

  private async load(tx: Tx, auth: AuthContext, draftId: string, expectedVersion?: number) {
    const [draft] = await tx.select().from(rejectionDrafts).where(eq(rejectionDrafts.id, draftId)).for('update');
    if (!draft) throw Errors.notFound();
    const row = await this.access.getApplication(tx, auth, draft.applicationId);
    if (expectedVersion !== undefined && draft.version !== expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Ce brouillon a été modifié entre-temps : rechargez-le.');
    }
    return { draft, ...row };
  }

  private assertOpen(draft: Draft) {
    if (draft.status === 'sent') throw new AppError(409, 'ALREADY_SENT', 'Ce message a déjà été envoyé.');
    if (draft.status === 'discarded') throw new AppError(409, 'DRAFT_DISCARDED', 'Ce brouillon a été abandonné.');
  }

  /** Changement de motif : le texte généré à partir de l'ancien motif doit être révisé avant envoi. */
  async changeReason(auth: AuthContext, draftId: string, input: ChangeDraftReasonInput, requestId: string | null): Promise<RejectionDraftDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { draft, job } = await this.load(tx, auth, draftId, input.expectedVersion);
      this.assertOpen(draft);
      await this.checkReason(tx, auth.tenantId, draft.applicationId, job.id, input);
      const signature = reasonSignature(input);
      const changed = signature !== draft.generatedReason;
      await tx
        .update(rejectionDrafts)
        .set({
          reason: input.reason,
          criterionKey: DRAFT_REASON_INFO[input.reason].needsCriterion ? (input.criterionKey ?? null) : null,
          detail: input.reason === 'other' ? (input.detail ?? null) : null,
          status: changed ? 'needs_revision' : draft.status === 'needs_revision' ? 'draft' : draft.status,
          approvedBy: changed ? null : draft.approvedBy,
          approvedAt: changed ? null : draft.approvedAt,
          reasonConfirmedBy: auth.userId,
          reasonConfirmedAt: new Date(),
          version: draft.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(rejectionDrafts.id, draftId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.rejection.reason_changed',
        resourceType: 'rejection_draft',
        resourceId: draftId,
        metadata: { applicationId: draft.applicationId, from: draft.reason, to: input.reason, needsRevision: changed },
        requestId,
      });
    });
    return this.get(auth, draftId);
  }

  async regenerate(auth: AuthContext, draftId: string, expectedVersion: number, requestId: string | null): Promise<RejectionDraftDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { draft, job } = await this.load(tx, auth, draftId, expectedVersion);
      this.assertOpen(draft);
      const criterionLabel = await this.checkReason(tx, auth.tenantId, draft.applicationId, job.id, { reason: draft.reason as DraftReason, criterionKey: draft.criterionKey });
      const text = await this.generateText(
        { reason: draft.reason as DraftReason, criterionLabel, detail: draft.detail, detailedFeedback: draft.detailedFeedback, language: draft.language },
        tx,
        auth.tenantId,
        auth.userId,
        draft.applicationId,
      );
      await tx
        .update(rejectionDrafts)
        .set({
          subject: text.subject,
          body: text.body,
          status: 'draft',
          approvedBy: null,
          approvedAt: null,
          generatedReason: reasonSignature({ reason: draft.reason as DraftReason, criterionKey: draft.criterionKey, detail: draft.detail }),
          modelVersion: modelLabel(text.model),
          promptVersion: text.model.promptVersions.rejection,
          generatedBy: auth.userId,
          version: draft.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(rejectionDrafts.id, draftId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.rejection.drafted',
        resourceType: 'rejection_draft',
        resourceId: draftId,
        metadata: { applicationId: draft.applicationId, reason: draft.reason, regenerated: true, modelVersion: modelLabel(text.model) },
        requestId,
      });
    });
    return this.get(auth, draftId);
  }

  /** Édition libre : toute modification annule une approbation antérieure. */
  async update(auth: AuthContext, draftId: string, input: UpdateRejectionDraftInput, requestId: string | null): Promise<RejectionDraftDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { draft } = await this.load(tx, auth, draftId, input.expectedVersion);
      this.assertOpen(draft);
      await tx
        .update(rejectionDrafts)
        .set({
          subject: input.subject,
          body: input.body,
          status: 'draft',
          approvedBy: null,
          approvedAt: null,
          // Révision manuelle : le texte correspond désormais au motif confirmé.
          generatedReason: reasonSignature({ reason: draft.reason as DraftReason, criterionKey: draft.criterionKey, detail: draft.detail }),
          version: draft.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(rejectionDrafts.id, draftId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.rejection.updated',
        resourceType: 'rejection_draft',
        resourceId: draftId,
        metadata: { applicationId: draft.applicationId, revisedAfterReasonChange: draft.status === 'needs_revision' },
        requestId,
      });
    });
    return this.get(auth, draftId);
  }

  async approve(auth: AuthContext, draftId: string, input: { expectedVersion: number; reinforcedReview?: boolean }, requestId: string | null): Promise<RejectionDraftDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { draft, application } = await this.load(tx, auth, draftId, input.expectedVersion);
      this.assertOpen(draft);
      if (draft.status === 'needs_revision') {
        throw new AppError(409, 'DRAFT_NEEDS_REVISION', 'Le motif a changé depuis la rédaction : régénérez ou révisez le message avant de l’approuver.');
      }
      if (draft.status === 'approved') return;
      if (application.status !== 'rejected') throw new AppError(409, 'AI_NOT_REJECTED', 'La candidature n’est plus au statut « Refusée ».');
      if (DRAFT_REASON_INFO[draft.reason as DraftReason].reinforced && !input.reinforcedReview) {
        throw new AppError(422, 'REINFORCED_REVIEW_REQUIRED', 'Motif « Autre » : confirmez la revue renforcée du message.', { reinforcedReview: ['Revue renforcée requise'] });
      }
      const preview = await this.emails.resolve(tx, auth, draft.applicationId, { subject: draft.subject, body: draft.body });
      if (!preview.canSend) throw new AppError(422, 'EMAIL_NOT_SENDABLE', preview.blockers[0] ?? 'Envoi impossible.');
      await tx
        .update(rejectionDrafts)
        .set({ status: 'approved', approvedBy: auth.userId, approvedAt: new Date(), version: draft.version + 1, updatedAt: new Date() })
        .where(eq(rejectionDrafts.id, draftId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.rejection.approved',
        resourceType: 'rejection_draft',
        resourceId: draftId,
        metadata: { applicationId: draft.applicationId, reason: draft.reason, version: draft.version + 1 },
        requestId,
      });
    });
    return this.get(auth, draftId);
  }

  async send(auth: AuthContext, draftId: string, expectedVersion: number, idempotencyKey: string | undefined, requestId: string | null): Promise<RejectionDraftDto> {
    if (!idempotencyKey) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'En-tête Idempotency-Key requis.');
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { draft, application } = await this.load(tx, auth, draftId);
      // Double clic ou renvoi réseau : le message déjà parti n'est pas renvoyé.
      if (draft.status === 'sent') return;
      if (draft.version !== expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Ce brouillon a été modifié entre-temps : relisez-le avant l’envoi.');
      if (draft.status !== 'approved') throw new AppError(409, 'DRAFT_NOT_APPROVED', 'Le message doit être approuvé avant l’envoi.');
      if (application.status !== 'rejected') throw new AppError(409, 'AI_NOT_REJECTED', 'La candidature n’est plus au statut « Refusée ».');
      const communication = await this.emails.sendInTx(
        tx,
        auth,
        draft.applicationId,
        { subject: draft.subject, body: draft.body },
        `rejection-${idempotencyKey}`.slice(0, 100),
        requestId,
        { via: 'rejection_draft', draftId },
      );
      const now = new Date();
      await tx
        .update(rejectionDrafts)
        .set({ status: 'sent', sentBy: auth.userId, sentAt: now, communicationId: communication.id, version: draft.version + 1, updatedAt: now })
        .where(eq(rejectionDrafts.id, draftId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.rejection.sent',
        resourceType: 'rejection_draft',
        resourceId: draftId,
        metadata: {
          applicationId: draft.applicationId,
          reason: draft.reason,
          draftedBy: draft.generatedBy,
          approvedBy: draft.approvedBy,
          communicationId: communication.id,
          version: draft.version,
        },
        requestId,
      });
    });
    return this.get(auth, draftId);
  }

  async discard(auth: AuthContext, draftId: string, requestId: string | null): Promise<RejectionDraftDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { draft } = await this.load(tx, auth, draftId);
      this.assertOpen(draft);
      await tx.update(rejectionDrafts).set({ status: 'discarded', version: draft.version + 1, updatedAt: new Date() }).where(eq(rejectionDrafts.id, draftId));
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'ai.rejection.discarded', resourceType: 'rejection_draft', resourceId: draftId, metadata: { applicationId: draft.applicationId }, requestId });
    });
    return this.get(auth, draftId);
  }

  async list(auth: AuthContext, applicationId: string): Promise<RejectionDraftDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getApplication(tx, auth, applicationId);
      const rows = await tx.select().from(rejectionDrafts).where(eq(rejectionDrafts.applicationId, applicationId)).orderBy(desc(rejectionDrafts.createdAt));
      const out: RejectionDraftDto[] = [];
      for (const d of rows) out.push(await this.dto(tx, auth, d));
      return out;
    });
  }

  async get(auth: AuthContext, draftId: string): Promise<RejectionDraftDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [draft] = await tx.select().from(rejectionDrafts).where(eq(rejectionDrafts.id, draftId));
      if (!draft) throw Errors.notFound();
      await this.access.getApplication(tx, auth, draft.applicationId);
      return this.dto(tx, auth, draft);
    });
  }

  private async dto(tx: Tx, auth: AuthContext, d: Draft): Promise<RejectionDraftDto> {
    const name = async (id: string | null) => (id ? ((await tx.select({ n: users.name }).from(users).where(eq(users.id, id)))[0]?.n ?? null) : null);
    const { application, job } = await this.access.getApplication(tx, auth, d.applicationId);
    const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
    const criterion = d.criterionKey ? providerCriteria(template.criteria).find((c) => c.key === d.criterionKey) : null;
    const preview = await this.emails.resolve(tx, auth, d.applicationId, { subject: d.subject, body: d.body });
    const sendBlockers: string[] = [];
    if (d.status === 'needs_revision') sendBlockers.push('Le motif a changé depuis la rédaction : révisez ou régénérez le message.');
    if (d.status === 'draft') sendBlockers.push('Le message doit être relu et approuvé avant l’envoi.');
    if (application.status !== 'rejected') sendBlockers.push('La candidature n’est plus au statut « Refusée ».');
    if ((OPEN as readonly string[]).includes(d.status)) sendBlockers.push(...preview.blockers);
    return {
      id: d.id,
      applicationId: d.applicationId,
      status: d.status,
      reason: d.reason as DraftReason,
      reasonLabel: DRAFT_REASON_INFO[d.reason as DraftReason]?.label ?? d.reason,
      criterionKey: d.criterionKey,
      criterionLabel: criterion?.label ?? null,
      detail: d.detail,
      detailedFeedback: d.detailedFeedback,
      language: d.language,
      subject: d.subject,
      body: d.body,
      version: d.version,
      modelVersion: d.modelVersion,
      promptVersion: d.promptVersion,
      generatedBy: await name(d.generatedBy),
      reasonConfirmedBy: await name(d.reasonConfirmedBy),
      approvedBy: await name(d.approvedBy),
      approvedAt: d.approvedAt?.toISOString() ?? null,
      sentBy: await name(d.sentBy),
      sentAt: d.sentAt?.toISOString() ?? null,
      communicationId: d.communicationId,
      createdAt: d.createdAt.toISOString(),
      preview: { to: preview.to, subject: preview.subject, body: preview.body, blockers: preview.blockers },
      sendBlockers: d.status === 'sent' || d.status === 'discarded' ? [] : sendBlockers,
    };
  }
}

function reasonSignature(v: { reason: DraftReason; criterionKey?: string | null; detail?: string | null }): string {
  const info = DRAFT_REASON_INFO[v.reason];
  return JSON.stringify([v.reason, info.needsCriterion ? (v.criterionKey ?? null) : null, v.reason === 'other' ? (v.detail ?? null) : null]);
}
