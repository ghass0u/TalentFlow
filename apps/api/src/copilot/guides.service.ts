import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  can,
  formatInZone,
  INTERVIEW_KIND_LABELS,
  type GenerateGuideInput,
  type GuideQuestion,
  type InterviewGuideDto,
  type UpdateGuideInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import {
  aiAnalysisRuns,
  aiReviews,
  applications,
  candidates,
  interviewGuides,
  interviewGuideVersions,
  interviewParticipants,
  interviews,
  jobStages,
  jobs,
  scorecardTemplates,
  users,
} from '../db/schema';
import { RecruitingAccess } from '../recruiting/access';
import { currentScorecardTemplate } from '../collaboration/defaults';
import { CopilotService, providerCriteria } from './copilot.service';
import { minimumGuideDuration, OutputBlocked, OutputInvalid, validateGuide, type ScreeningOutput } from './gateway';
import { AI_PROVIDER, modelLabel, type AiProvider, type GuideRequest } from './provider';

type Guide = typeof interviewGuides.$inferSelect;

/**
 * Guides d'entretien (Module B). Noyau de questions communes par poste et par
 * étape (comparabilité), complété par des clarifications issues uniquement
 * d'observations confirmées ou corrigées par une personne.
 */
@Injectable()
export class GuidesService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly copilot: CopilotService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
  ) {}

  async generate(auth: AuthContext, applicationId: string, input: GenerateGuideInput, requestId: string | null): Promise<InterviewGuideDto> {
    const id = await this.db.withTenant(auth.tenantId, async (tx) => {
      const { application, job } = await this.access.getApplication(tx, auth, applicationId);
      const settings = await this.copilot.loadSettings(tx, auth.tenantId);
      if (!settings?.enabled) throw new AppError(409, 'AI_DISABLED', 'Le Copilot n’est pas activé pour cet espace.');
      const model = this.copilot.model;
      if (!model) throw new AppError(503, 'AI_MODEL_NOT_APPROVED', 'La version du modèle n’est pas approuvée.');
      if (input.interviewId) await this.interviewOf(tx, applicationId, input.interviewId);

      const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
      const all = providerCriteria(template.criteria);
      const core = all.filter((c) => c.stage !== 'screening');
      if (core.length === 0) {
        throw new AppError(422, 'AI_NO_CRITERIA', 'Aucun critère de la grille n’est évalué en entretien : complétez la grille de l’offre.');
      }
      const { clarifications, runId } = await this.clarifications(tx, applicationId, all);
      const minimum = minimumGuideDuration(core.length);
      if (input.durationMinutes < minimum) {
        throw new AppError(422, 'GUIDE_DURATION_TOO_SHORT', `Durée insuffisante pour couvrir les ${core.length} critères : prévoyez au moins ${minimum} minutes.`, {
          durationMinutes: [`${minimum} minutes minimum`],
        });
      }
      const request: GuideRequest = {
        promptVersion: model.promptVersions.guide,
        language: input.language,
        durationMinutes: input.durationMinutes,
        jobTitle: job.title,
        criteria: core,
        // Les clarifications non prises par le temps disponible sont abandonnées, jamais les questions communes.
        clarifications: clarifications.slice(0, Math.max(0, Math.floor((input.durationMinutes - minimum) / 3))),
      };
      let questions: GuideQuestion[];
      try {
        questions = validateGuide(await this.provider.interviewGuide(request), input.durationMinutes, new Set(all.map((c) => c.key)));
      } catch (err) {
        if (err instanceof OutputBlocked) {
          await this.audit.record(tx, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            action: 'ai.output.blocked',
            resourceType: 'interview_guide',
            resourceId: null,
            metadata: { applicationId, reason: err.code },
          });
          throw new AppError(422, 'AI_OUTPUT_BLOCKED', 'La proposition contenait un contenu non conforme : elle a été bloquée. Rédigez le guide manuellement ou réessayez.');
        }
        if (err instanceof OutputInvalid) throw new AppError(502, 'AI_OUTPUT_INVALID', 'La proposition du modèle était invalide. Réessayez.');
        throw new AppError(503, 'AI_PROVIDER_ERROR', 'Le service de génération est indisponible. Réessayez plus tard.');
      }
      const guideId = newId();
      await tx.insert(interviewGuides).values({
        id: guideId,
        tenantId: auth.tenantId,
        applicationId,
        jobId: job.id,
        interviewId: input.interviewId ?? null,
        runId,
        criteriaVersion: template.version,
        language: input.language,
        durationMinutes: input.durationMinutes,
        questions,
        modelVersion: modelLabel(model),
        promptVersion: model.promptVersions.guide,
        generatedBy: auth.userId,
        updatedBy: auth.userId,
      });
      await tx.insert(interviewGuideVersions).values({ id: newId(), tenantId: auth.tenantId, guideId, version: 1, questions, authorId: auth.userId });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.guide.generated',
        resourceType: 'interview_guide',
        resourceId: guideId,
        metadata: {
          applicationId,
          candidateId: application.candidateId,
          criteriaVersion: template.version,
          modelVersion: modelLabel(model),
          promptVersion: model.promptVersions.guide,
          questions: questions.length,
          clarifications: request.clarifications.length,
        },
        requestId,
      });
      return guideId;
    });
    return this.get(auth, id);
  }

  /** Points à clarifier : observations non documentées, confirmées ou corrigées par une personne. */
  private async clarifications(tx: Tx, applicationId: string, criteria: ReturnType<typeof providerCriteria>) {
    const [run] = await tx
      .select()
      .from(aiAnalysisRuns)
      .where(and(eq(aiAnalysisRuns.applicationId, applicationId), inArray(aiAnalysisRuns.status, ['ready_for_review', 'reviewed'])))
      .orderBy(desc(aiAnalysisRuns.createdAt))
      .limit(1);
    if (!run?.output) return { clarifications: [] as GuideRequest['clarifications'], runId: null };
    const reviews = await tx.select().from(aiReviews).where(eq(aiReviews.runId, run.id)).orderBy(desc(aiReviews.createdAt));
    const latest = new Map<string, (typeof reviews)[number]>();
    for (const r of reviews) if (!latest.has(r.criterionKey)) latest.set(r.criterionKey, r);
    const labels = new Map(criteria.map((c) => [c.key, c.label]));
    const out: GuideRequest['clarifications'] = [];
    for (const a of (run.output as ScreeningOutput).assessments) {
      const review = latest.get(a.criterionKey);
      if (!review || review.decision === 'ignored' || !labels.has(a.criterionKey)) continue;
      const status = review.decision === 'corrected' && review.correctedStatus ? review.correctedStatus : a.evidenceStatus;
      if (status !== 'not_found' && status !== 'ambiguous' && status !== 'contradictory') continue;
      const evidence = a.evidence.find((e) => e.verified);
      out.push({
        criterionKey: a.criterionKey,
        label: labels.get(a.criterionKey)!,
        status,
        quote: status === 'ambiguous' && evidence ? evidence.quote.slice(0, 160) : null,
        source: evidence ? { documentId: evidence.documentId, page: evidence.page } : null,
      });
    }
    return { clarifications: out, runId: run.id };
  }

  private async interviewOf(tx: Tx, applicationId: string, interviewId: string) {
    const [interview] = await tx.select().from(interviews).where(and(eq(interviews.id, interviewId), eq(interviews.applicationId, applicationId)));
    if (!interview) throw new AppError(422, 'VALIDATION_FAILED', 'Entretien introuvable pour cette candidature.', { interviewId: ['Entretien introuvable'] });
    if (interview.status === 'cancelled') throw new AppError(409, 'INTERVIEW_CANCELLED', 'Cet entretien est annulé.');
    return interview;
  }

  /**
   * Accès à un guide : équipe de l'offre (gestion), ou participant de
   * l'entretien auquel le guide est partagé (lecture et adaptation).
   */
  private async access_(tx: Tx, auth: AuthContext, guideId: string, opts: { forUpdate?: boolean } = {}) {
    const query = tx.select().from(interviewGuides).where(eq(interviewGuides.id, guideId));
    const [guide] = opts.forUpdate ? await query.for('update') : await query;
    if (!guide) throw Errors.notFound();
    if (can(auth.role, 'ai.guides.manage')) {
      try {
        await this.access.getApplication(tx, auth, guide.applicationId);
        return { guide, manage: true };
      } catch {
        // Hors scope de l'offre : on tente l'accès participant.
      }
    }
    if (guide.status === 'shared' && guide.interviewId && (await this.isParticipant(tx, auth, guide.interviewId))) {
      const [app] = await tx.select({ archivedAt: applications.archivedAt }).from(applications).where(eq(applications.id, guide.applicationId));
      if (app && !app.archivedAt) return { guide, manage: false };
    }
    throw Errors.notFound();
  }

  private async isParticipant(tx: Tx, auth: AuthContext, interviewId: string) {
    const [p] = await tx
      .select()
      .from(interviewParticipants)
      .where(and(eq(interviewParticipants.interviewId, interviewId), eq(interviewParticipants.userId, auth.userId)));
    return !!p;
  }

  async get(auth: AuthContext, guideId: string): Promise<InterviewGuideDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { guide, manage } = await this.access_(tx, auth, guideId);
      return this.dto(tx, guide, manage);
    });
  }

  async listForApplication(auth: AuthContext, applicationId: string): Promise<InterviewGuideDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getApplication(tx, auth, applicationId);
      const rows = await tx.select().from(interviewGuides).where(eq(interviewGuides.applicationId, applicationId)).orderBy(desc(interviewGuides.createdAt));
      const out: InterviewGuideDto[] = [];
      for (const g of rows) out.push(await this.dto(tx, g, true));
      return out;
    });
  }

  /** Guide partagé d'un entretien, pour ses participants (US-AI-04.2). */
  async forInterview(auth: AuthContext, interviewId: string): Promise<InterviewGuideDto | null> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const interview = await this.access.getInterview(tx, auth, interviewId);
      const [guide] = await tx
        .select()
        .from(interviewGuides)
        .where(and(eq(interviewGuides.interviewId, interview.id), eq(interviewGuides.status, 'shared')))
        .orderBy(desc(interviewGuides.sharedAt))
        .limit(1);
      if (!guide) return null;
      const { manage } = await this.access_(tx, auth, guide.id);
      return this.dto(tx, guide, manage);
    });
  }

  async version(auth: AuthContext, guideId: string, version: number): Promise<{ version: number; questions: GuideQuestion[]; author: string | null; at: string }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access_(tx, auth, guideId);
      const [row] = await tx
        .select({ v: interviewGuideVersions, name: users.name })
        .from(interviewGuideVersions)
        .leftJoin(users, eq(users.id, interviewGuideVersions.authorId))
        .where(and(eq(interviewGuideVersions.guideId, guideId), eq(interviewGuideVersions.version, version)));
      if (!row) throw Errors.notFound();
      return { version: row.v.version, questions: row.v.questions as GuideQuestion[], author: row.name, at: row.v.createdAt.toISOString() };
    });
  }

  async update(auth: AuthContext, guideId: string, input: UpdateGuideInput, requestId: string | null): Promise<InterviewGuideDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { guide } = await this.access_(tx, auth, guideId, { forUpdate: true });
      if (guide.version !== input.expectedVersion) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Ce guide a été modifié entre-temps : rechargez-le pour voir la dernière version.');
      }
      if (guide.interviewId) {
        const [interview] = await tx.select({ status: interviews.status }).from(interviews).where(eq(interviews.id, guide.interviewId));
        if (interview?.status === 'cancelled') throw new AppError(409, 'INTERVIEW_CANCELLED', 'L’entretien est annulé : le guide n’est plus modifiable.');
      }
      const ids = new Set<string>();
      const questions = input.questions.map((q, i) => {
        let id = q.id;
        if (ids.has(id)) id = `q${i + 1}_${newId().slice(-6)}`;
        ids.add(id);
        return { ...q, id };
      });
      const version = guide.version + 1;
      const now = new Date();
      await tx.update(interviewGuides).set({ questions, version, updatedBy: auth.userId, updatedAt: now }).where(eq(interviewGuides.id, guideId));
      await tx.insert(interviewGuideVersions).values({ id: newId(), tenantId: auth.tenantId, guideId, version, questions, authorId: auth.userId });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.guide.updated',
        resourceType: 'interview_guide',
        resourceId: guideId,
        metadata: { applicationId: guide.applicationId, version, questions: questions.length },
        requestId,
      });
    });
    return this.get(auth, guideId);
  }

  async share(auth: AuthContext, guideId: string, input: { expectedVersion: number; interviewId: string }, requestId: string | null): Promise<InterviewGuideDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { guide, manage } = await this.access_(tx, auth, guideId, { forUpdate: true });
      if (!manage) throw Errors.notFound();
      if (guide.version !== input.expectedVersion) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Ce guide a été modifié entre-temps : relisez la dernière version avant de la partager.');
      }
      await this.interviewOf(tx, guide.applicationId, input.interviewId);
      const now = new Date();
      await tx
        .update(interviewGuides)
        .set({ status: 'shared', interviewId: input.interviewId, sharedBy: auth.userId, sharedAt: now, updatedAt: now })
        .where(eq(interviewGuides.id, guideId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.guide.shared',
        resourceType: 'interview_guide',
        resourceId: guideId,
        metadata: { applicationId: guide.applicationId, interviewId: input.interviewId, version: guide.version },
        requestId,
      });
    });
    return this.get(auth, guideId);
  }

  private async dto(tx: Tx, g: Guide, manage: boolean): Promise<InterviewGuideDto> {
    const [ctx] = await tx
      .select({ jobTitle: jobs.title, first: candidates.firstName, last: candidates.lastName, stage: jobStages.label })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
      .where(eq(applications.id, g.applicationId));
    let interviewLabel: string | null = null;
    let cancelled = false;
    if (g.interviewId) {
      const [i] = await tx.select().from(interviews).where(eq(interviews.id, g.interviewId));
      if (i) {
        interviewLabel = `${INTERVIEW_KIND_LABELS[i.kind]} · ${formatInZone(i.startAt.toISOString(), i.timezone)}`;
        cancelled = i.status === 'cancelled';
      }
    }
    const versions = await tx
      .select({ version: interviewGuideVersions.version, name: users.name, at: interviewGuideVersions.createdAt })
      .from(interviewGuideVersions)
      .leftJoin(users, eq(users.id, interviewGuideVersions.authorId))
      .where(eq(interviewGuideVersions.guideId, g.id))
      .orderBy(desc(interviewGuideVersions.version));
    const [template] = await tx
      .select({ criteria: scorecardTemplates.criteria })
      .from(scorecardTemplates)
      .where(and(eq(scorecardTemplates.jobId, g.jobId), eq(scorecardTemplates.version, g.criteriaVersion)));
    const name = async (id: string | null) => (id ? ((await tx.select({ n: users.name }).from(users).where(eq(users.id, id)))[0]?.n ?? null) : null);
    return {
      id: g.id,
      applicationId: g.applicationId,
      interviewId: g.interviewId,
      interviewLabel,
      status: g.status,
      language: g.language,
      durationMinutes: g.durationMinutes,
      questions: g.questions as GuideQuestion[],
      version: g.version,
      criteriaVersion: g.criteriaVersion,
      modelVersion: g.modelVersion,
      promptVersion: g.promptVersion,
      generatedBy: await name(g.generatedBy),
      updatedBy: await name(g.updatedBy),
      sharedBy: await name(g.sharedBy),
      sharedAt: g.sharedAt?.toISOString() ?? null,
      createdAt: g.createdAt.toISOString(),
      updatedAt: g.updatedAt.toISOString(),
      header: { jobTitle: ctx?.jobTitle ?? '', candidateName: ctx ? `${ctx.first} ${ctx.last}` : '', stage: interviewLabel ?? ctx?.stage ?? null },
      versions: versions.map((v) => ({ version: v.version, author: v.name, at: v.at.toISOString() })),
      criteria: template ? providerCriteria(template.criteria).map((c) => ({ key: c.key, label: c.label, definition: c.definition })) : [],
      canEdit: !cancelled && (manage || g.status === 'shared'),
    };
  }
}
