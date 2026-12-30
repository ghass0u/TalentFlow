import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import {
  JOB_CLOSE_REASONS,
  OFFER_STATUS_LABELS,
  type CloseJobWithDecisionsInput,
  type JobClosureDto,
  type JobClosureResultDto,
  type JobDto,
  type ReopenJobInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { DbService } from '../db/db.service';
import { applications, candidates, emailTemplates, jobStages, jobs } from '../db/schema';
import { EmailsService } from '../collaboration/emails.service';
import { JobsService } from '../recruiting/jobs.service';
import { PipelineService } from '../recruiting/pipeline.service';
import { RecruitingAccess } from '../recruiting/access';
import { OffersService } from './offers.service';

const DEFAULT_TEMPLATE = 'Réponse après étude du dossier';

/**
 * Clôture d'un recrutement (US-13.2) : une décision explicite par candidature
 * encore active (refus avec motif et email facultatif, ou maintien en attente),
 * confirmée par un récapitulatif. Aucun refus implicite ni envoi groupé caché.
 * Chaque candidature garde ses propres règles de conservation.
 */
@Injectable()
export class ClosureService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly pipeline: PipelineService,
    private readonly emails: EmailsService,
    private readonly offers: OffersService,
    private readonly jobsService: JobsService,
  ) {}

  async preview(auth: AuthContext, jobId: string): Promise<JobClosureDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId);
      const rows = await tx
        .select({
          applicationId: applications.id,
          first: candidates.firstName,
          last: candidates.lastName,
          email: candidates.email,
          restrictedAt: candidates.restrictedAt,
          stageName: jobStages.label,
          stageCategory: jobStages.category,
          stageEnteredAt: applications.stageEnteredAt,
        })
        .from(applications)
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
        .where(and(eq(applications.jobId, jobId), eq(applications.status, 'active'), isNull(applications.archivedAt)))
        .orderBy(asc(jobStages.position), asc(candidates.lastName));
      const open = await this.offers.openOffersForJob(tx, jobId);
      const [{ hired: hiredCount }] = (await tx
        .select({ hired: count() })
        .from(applications)
        .where(and(eq(applications.jobId, jobId), eq(applications.status, 'hired')))) as [{ hired: number }];
      const templates = await tx
        .select({ id: emailTemplates.id, name: emailTemplates.name })
        .from(emailTemplates)
        .where(eq(emailTemplates.active, true))
        .orderBy(asc(emailTemplates.name));
      const now = Date.now();
      return {
        jobId,
        version: job.version,
        status: job.status,
        openings: job.openings,
        hired: hiredCount,
        active: rows.map((r) => {
          const offer = open.find((o) => o.applicationId === r.applicationId);
          return {
            applicationId: r.applicationId,
            candidateName: `${r.first} ${r.last}`,
            stageName: r.stageName,
            stageCategory: r.stageCategory,
            daysInStage: Math.floor((now - r.stageEnteredAt.getTime()) / 86_400_000),
            openOffer: offer ? { id: offer.id, status: offer.status } : null,
            hasEmail: Boolean(r.email),
            restricted: Boolean(r.restrictedAt),
          };
        }),
        blockingOffers: open.length,
        defaultTemplateId: templates.find((t) => t.name === DEFAULT_TEMPLATE)?.id ?? null,
        templates,
      };
    });
  }

  async close(auth: AuthContext, jobId: string, input: CloseJobWithDecisionsInput, requestId: string | null): Promise<{ job: JobDto; result: JobClosureResultDto }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      if (job.version !== input.expectedVersion) throw Errors.conflict({ version: job.version });
      if (job.status === 'closed') throw new AppError(409, 'INVALID_JOB_STATUS', 'Ce recrutement est déjà clôturé.', undefined, { status: job.status });

      const open = await this.offers.openOffersForJob(tx, jobId);
      if (open.length) {
        throw new AppError(
          409,
          'OFFERS_IN_PROGRESS',
          `${open.length} proposition(s) d’embauche en cours (${[...new Set(open.map((o) => OFFER_STATUS_LABELS[o.status]))].join(', ')}) : enregistrez la réponse ou retirez-les avant de clôturer.`,
          undefined,
          { applicationIds: open.map((o) => o.applicationId) },
        );
      }

      // Une décision explicite, et une seule, par candidature encore active.
      const active = await tx
        .select({ id: applications.id, version: applications.version })
        .from(applications)
        .where(and(eq(applications.jobId, jobId), eq(applications.status, 'active'), isNull(applications.archivedAt)))
        .for('update');
      const activeIds = new Set(active.map((a) => a.id));
      const decided = new Map(input.decisions.map((d) => [d.applicationId, d]));
      const missing = [...activeIds].filter((id) => !decided.has(id));
      const unknown = [...decided.keys()].filter((id) => !activeIds.has(id));
      if (missing.length || unknown.length || decided.size !== input.decisions.length) {
        throw new AppError(422, 'DECISIONS_REQUIRED', 'Choisissez une action pour chaque candidature encore en cours.', undefined, {
          missing,
          unknown,
        });
      }

      const [rejectStage] = await tx
        .select({ id: jobStages.id })
        .from(jobStages)
        .where(and(eq(jobStages.jobId, jobId), eq(jobStages.category, 'rejected'), eq(jobStages.isActive, true)))
        .orderBy(asc(jobStages.position))
        .limit(1);

      const result: JobClosureResultDto = { rejected: 0, kept: 0, emailsQueued: 0, skippedEmails: [], reasonCode: input.reasonCode };
      for (const d of input.decisions) {
        if (d.action === 'keep') {
          result.kept++;
          continue;
        }
        if (!rejectStage) throw new AppError(409, 'PIPELINE_INCOMPLETE', 'Le pipeline n’a pas d’étape « Refusée ».');
        await this.pipeline.transitionInTx(
          tx,
          auth,
          d.applicationId,
          { toStageId: rejectStage.id, expectedVersion: 0, reason: d.reason, comment: `Clôture du recrutement : ${JOB_CLOSE_REASONS[input.reasonCode]}` },
          { skipVersionCheck: true },
        );
        result.rejected++;
        if (d.templateId) {
          const sent = await this.emails.queueFromTemplate(tx, auth, d.applicationId, d.templateId, { via: 'job_closure', jobId });
          if ('blocked' in sent) result.skippedEmails.push({ applicationId: d.applicationId, reason: sent.blocked });
          else result.emailsQueued++;
        }
      }

      const label = JOB_CLOSE_REASONS[input.reasonCode];
      const now = new Date();
      await tx
        .update(jobs)
        .set({
          status: 'closed',
          closedAt: now,
          closeReason: input.comment ? `${label} — ${input.comment}` : label,
          closeReasonCode: input.reasonCode,
          version: job.version + 1,
          updatedAt: now,
        })
        .where(eq(jobs.id, jobId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'job.closed',
        resourceType: 'job',
        resourceId: jobId,
        metadata: { reasonCode: input.reasonCode, rejected: result.rejected, kept: result.kept, emailsQueued: result.emailsQueued },
        requestId,
      });
      return { job: await this.jobsService.loadDto(tx, auth, jobId), result };
    });
  }

  /** Réouverture contrôlée : le recrutement repasse « Suspendu », à republier explicitement. */
  async reopen(auth: AuthContext, jobId: string, input: ReopenJobInput, requestId: string | null): Promise<JobDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      if (job.version !== input.expectedVersion) throw Errors.conflict({ version: job.version });
      if (job.status !== 'closed') throw new AppError(409, 'INVALID_JOB_STATUS', 'Seul un recrutement clôturé peut être rouvert.', undefined, { status: job.status });
      const now = new Date();
      await tx
        .update(jobs)
        .set({ status: 'paused', closedAt: null, closeReason: null, closeReasonCode: null, version: job.version + 1, updatedAt: now })
        .where(eq(jobs.id, jobId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'job.closure_reverted',
        resourceType: 'job',
        resourceId: jobId,
        metadata: { previousReason: job.closeReasonCode ?? null, reason: input.reason },
        requestId,
      });
      return this.jobsService.loadDto(tx, auth, jobId);
    });
  }
}

