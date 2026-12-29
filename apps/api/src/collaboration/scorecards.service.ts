import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { InterviewDto, SaveScorecardInput, ScorecardCriterion, ScorecardDto } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { interviewParticipants, scorecardEvents, scorecardSubmissions, scorecardTemplates } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from '../recruiting/access';
import { currentScorecardTemplate } from './defaults';
import { InterviewsService } from './interviews.service';

const locked = () => new AppError(409, 'SCORECARD_LOCKED', 'Cette évaluation est déjà soumise. Demandez sa réouverture à l’équipe recrutement.');

/** Scorecards (US-06.2) : brouillon autosauvegardé, soumission verrouillée, réouverture tracée. */
@Injectable()
export class ScorecardsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly interviewsService: InterviewsService,
  ) {}

  async saveDraft(auth: AuthContext, interviewId: string, input: SaveScorecardInput): Promise<ScorecardDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { submission } = await this.editable(tx, auth, interviewId);
      if (submission.status === 'submitted') throw locked();
      await this.write(tx, submission, input);
      const all = await this.interviewsService.scorecardsFor(tx, [interviewId]);
      return all.find((s) => s.id === submission.id)!;
    });
  }

  async submit(auth: AuthContext, interviewId: string, input: SaveScorecardInput, requestId: string | null): Promise<InterviewDto> {
    // La saisie est enregistrée dans sa propre transaction : elle est conservée même si la soumission est refusée.
    try {
      await this.saveDraft(auth, interviewId, input);
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'SCORECARD_LOCKED')) throw err;
    }
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { interview, submission, criteria } = await this.editable(tx, auth, interviewId);
      // Double soumission (double clic, renvoi réseau) : sans effet.
      if (submission.status === 'submitted') return this.interviewsService.loadDto(tx, auth, interviewId);
      if (interview.startAt.getTime() > Date.now()) {
        throw new AppError(409, 'SCORECARD_TOO_EARLY', 'L’évaluation se soumet une fois l’entretien commencé. Votre brouillon est conservé.');
      }
      const answers = submission.answers as Record<string, { level: string | null }>;
      const missing = criteria.filter((c) => c.required && !answers[c.key]?.level);
      if (missing.length > 0) {
        throw new AppError(
          422,
          'SCORECARD_INCOMPLETE',
          'Certains critères obligatoires ne sont pas évalués. Votre saisie est conservée.',
          Object.fromEntries(missing.map((c) => [`answers.${c.key}`, ['Niveau requis']])),
        );
      }
      const now = new Date();
      await tx
        .update(scorecardSubmissions)
        .set({ status: 'submitted', submittedAt: now, updatedAt: now, version: submission.version + 1 })
        .where(eq(scorecardSubmissions.id, submission.id));
      await tx.insert(scorecardEvents).values({
        id: newId(),
        tenantId: auth.tenantId,
        submissionId: submission.id,
        applicationId: interview.applicationId,
        type: 'submitted',
        actorId: auth.userId,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'scorecard.submitted',
        resourceType: 'scorecard',
        resourceId: submission.id,
        metadata: { interviewId },
        requestId,
      });
      await this.outbox.enqueue(tx, auth.tenantId, {
        type: 'event.scorecard_submitted',
        payload: { scorecardId: submission.id, interviewId, applicationId: interview.applicationId },
      });
      return this.interviewsService.loadDto(tx, auth, interviewId);
    });
  }

  /** Réouverture par l'équipe recrutement (« édition contrôlée et journalisée »). */
  async reopen(auth: AuthContext, scorecardId: string, reason: string, requestId: string | null): Promise<InterviewDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [submission] = await tx.select().from(scorecardSubmissions).where(eq(scorecardSubmissions.id, scorecardId)).for('update');
      if (!submission) throw Errors.notFound();
      const interview = await this.access.getInterview(tx, auth, submission.interviewId);
      if (submission.status !== 'submitted') throw new AppError(409, 'SCORECARD_NOT_SUBMITTED', 'Cette évaluation n’est pas soumise.');
      const now = new Date();
      await tx
        .update(scorecardSubmissions)
        .set({ status: 'draft', reopenedAt: now, updatedAt: now, version: submission.version + 1 })
        .where(eq(scorecardSubmissions.id, scorecardId));
      await tx.insert(scorecardEvents).values({
        id: newId(),
        tenantId: auth.tenantId,
        submissionId: scorecardId,
        applicationId: interview.applicationId,
        type: 'reopened',
        actorId: auth.userId,
        reason,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'scorecard.reopened',
        resourceType: 'scorecard',
        resourceId: scorecardId,
        metadata: { interviewId: interview.id },
        requestId,
      });
      return this.interviewsService.loadDto(tx, auth, interview.id);
    });
  }

  /** Vérifie la participation et retourne (en la créant si besoin) la scorecard de l'utilisateur. */
  private async editable(tx: Tx, auth: AuthContext, interviewId: string) {
    const interview = await this.access.getInterview(tx, auth, interviewId, { forUpdate: true });
    const [participant] = await tx
      .select()
      .from(interviewParticipants)
      .where(and(eq(interviewParticipants.interviewId, interviewId), eq(interviewParticipants.userId, auth.userId)));
    if (!participant) throw new AppError(403, 'NOT_A_PARTICIPANT', 'Seuls les participants à l’entretien peuvent l’évaluer.');
    if (interview.status === 'cancelled') throw new AppError(409, 'INTERVIEW_CANCELLED', 'Cet entretien est annulé.');

    let [submission] = await tx
      .select()
      .from(scorecardSubmissions)
      .where(and(eq(scorecardSubmissions.interviewId, interviewId), eq(scorecardSubmissions.interviewerId, auth.userId)));
    if (!submission) {
      const template = await currentScorecardTemplate(tx, auth.tenantId, interview.jobId);
      [submission] = await tx
        .insert(scorecardSubmissions)
        .values({ id: newId(), tenantId: auth.tenantId, interviewId, interviewerId: auth.userId, templateId: template.id })
        .returning();
    }
    const [template] = await tx.select().from(scorecardTemplates).where(eq(scorecardTemplates.id, submission!.templateId));
    return { interview, submission: submission!, criteria: template!.criteria as ScorecardCriterion[] };
  }

  /** N'enregistre que les critères de la grille ; les clés inconnues sont ignorées. */
  private async write(tx: Tx, submission: typeof scorecardSubmissions.$inferSelect, input: SaveScorecardInput) {
    const [template] = await tx.select().from(scorecardTemplates).where(eq(scorecardTemplates.id, submission.templateId));
    const keys = new Set((template!.criteria as ScorecardCriterion[]).map((c) => c.key));
    const answers = Object.fromEntries(
      Object.entries(input.answers)
        .filter(([k]) => keys.has(k))
        .map(([k, v]) => [k, { level: v.level ?? null, note: v.note?.trim() || null }]),
    ) as Record<string, { level: string | null; note: string | null }>;
    await tx
      .update(scorecardSubmissions)
      .set({ answers, comment: input.comment?.trim() || null, recommendation: input.recommendation ?? null, updatedAt: new Date() })
      .where(eq(scorecardSubmissions.id, submission.id));
    return answers;
  }
}

