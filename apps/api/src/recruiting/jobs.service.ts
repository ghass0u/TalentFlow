import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { randomBytes } from 'node:crypto';
import type {
  CreateJobInput,
  JobDto,
  JobStatus,
  JobSummaryDto,
  SourceDto,
  StageDto,
  UpdateJobInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { applications, jobStages, jobs, memberships, sources, tenants, users } from '../db/schema';
import { RecruitingAccess } from './access';
import { createDefaultScorecard } from '../collaboration/defaults';
import { createDefaultStages } from './defaults';

const ownerUser = alias(users, 'owner_user');
const hmUser = alias(users, 'hm_user');

/** Transitions de statut autorisées (US-02.2). */
const STATUS_TRANSITIONS: Record<'publish' | 'pause' | 'close', JobStatus[]> = {
  publish: ['draft', 'paused'],
  pause: ['open'],
  close: ['draft', 'open', 'paused'],
};

const invalidStatus = (status: JobStatus) =>
  new AppError(409, 'INVALID_JOB_STATUS', `Action impossible sur une offre au statut « ${status} ».`, undefined, { status });

export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Champs requis pour publier : une offre publique doit être compréhensible par un candidat. */
export function missingForPublish(job: typeof jobs.$inferSelect): string[] {
  const missing: string[] = [];
  if (!job.title?.trim()) missing.push('title');
  if (!job.description?.trim()) missing.push('description');
  if (!job.location?.trim() && job.workplaceType !== 'remote') missing.push('location');
  if (!job.employmentType) missing.push('employmentType');
  return missing;
}

export const toStageDto = (s: typeof jobStages.$inferSelect): StageDto => ({
  id: s.id,
  key: s.key,
  label: s.label,
  category: s.category,
  position: s.position,
  isTerminal: s.category === 'hired' || s.category === 'rejected' || s.category === 'withdrawn',
});

@Injectable()
export class JobsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async list(auth: AuthContext, filters: { status?: JobStatus[] }): Promise<JobSummaryDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rows = await tx
        .select({
          job: jobs,
          ownerName: ownerUser.name,
          hmName: hmUser.name,
          activeApplications: sql<number>`(SELECT count(*)::int FROM ${applications} a WHERE a.job_id = "jobs"."id" AND a.status = 'active')`,
        })
        .from(jobs)
        .leftJoin(ownerUser, eq(ownerUser.id, jobs.ownerId))
        .leftJoin(hmUser, eq(hmUser.id, jobs.hiringManagerId))
        .where(and(this.access.jobScope(auth), filters.status?.length ? inArray(jobs.status, filters.status) : undefined))
        .orderBy(sql`CASE ${jobs.status} WHEN 'open' THEN 0 WHEN 'draft' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END`, desc(jobs.updatedAt));
      return rows.map((r) => this.toSummary(r.job, r.ownerName, r.hmName, r.activeApplications));
    });
  }

  async get(auth: AuthContext, jobId: string): Promise<JobDto> {
    return this.db.withTenant(auth.tenantId, (tx) => this.loadDto(tx, auth, jobId));
  }

  async create(auth: AuthContext, input: CreateJobInput, requestId: string | null): Promise<JobDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.assertMembers(tx, [input.hiringManagerId, input.ownerId]);
      const id = newId();
      await tx.insert(jobs).values({
        id,
        tenantId: auth.tenantId,
        title: input.title,
        department: input.department ?? null,
        location: input.location ?? null,
        workplaceType: input.workplaceType ?? null,
        employmentType: input.employmentType,
        description: input.description ?? null,
        salaryMin: input.salaryMin ?? null,
        salaryMax: input.salaryMax ?? null,
        currency: input.currency ?? null,
        salaryPeriod: input.salaryPeriod ?? null,
        ownerId: input.ownerId ?? auth.userId,
        hiringManagerId: input.hiringManagerId ?? null,
        openings: input.openings ?? 1,
        createdBy: auth.userId,
      });
      await createDefaultStages(tx, auth.tenantId, id);
      await createDefaultScorecard(tx, auth.tenantId, id, auth.userId);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'job.created',
        resourceType: 'job',
        resourceId: id,
        requestId,
      });
      return this.loadDto(tx, auth, id);
    });
  }

  async update(auth: AuthContext, jobId: string, input: UpdateJobInput, requestId: string | null): Promise<JobDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      if (job.version !== input.version) throw Errors.conflict({ version: job.version });
      if (job.status === 'closed') throw invalidStatus(job.status);

      const { version: _version, ...changes } = input;
      if (!this.access.isTenantWide(auth) && (changes.ownerId !== undefined || changes.hiringManagerId !== undefined)) {
        throw new AppError(403, 'FORBIDDEN', 'Seul le recrutement peut modifier le responsable ou le Hiring Manager.');
      }
      await this.assertMembers(tx, [changes.hiringManagerId, changes.ownerId]);

      // La cohérence de la fourchette se vérifie sur l'état final (fusion avec l'existant).
      const merged = { ...job, ...changes };
      if (merged.salaryMin != null && merged.salaryMax != null && merged.salaryMin > merged.salaryMax) {
        throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
          salaryMax: ['Le maximum doit être supérieur ou égal au minimum'],
        });
      }
      if ((merged.salaryMin != null || merged.salaryMax != null) && (!merged.currency || !merged.salaryPeriod)) {
        throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
          ...(merged.currency ? {} : { currency: ['Devise requise'] }),
          ...(merged.salaryPeriod ? {} : { salaryPeriod: ['Périodicité requise'] }),
        });
      }
      if (job.status !== 'draft' && missingForPublish(merged as typeof job).length > 0) {
        throw new AppError(422, 'VALIDATION_FAILED', 'Une offre publiée doit rester complète.', {
          ...Object.fromEntries(missingForPublish(merged as typeof job).map((f) => [f, ['Champ requis pour une offre publiée']])),
        });
      }

      await tx
        .update(jobs)
        .set({ ...changes, version: job.version + 1, updatedAt: new Date() })
        .where(eq(jobs.id, jobId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'job.updated',
        resourceType: 'job',
        resourceId: jobId,
        metadata: { fields: Object.keys(changes) },
        requestId,
      });
      return this.loadDto(tx, auth, jobId);
    });
  }

  async publish(auth: AuthContext, jobId: string, requestId: string | null): Promise<JobDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      if (job.status === 'open') return this.loadDto(tx, auth, jobId); // idempotent
      if (!STATUS_TRANSITIONS.publish.includes(job.status)) throw invalidStatus(job.status);

      const missing = missingForPublish(job);
      if (missing.length > 0) {
        throw new AppError(
          422,
          'INCOMPLETE_JOB',
          'Complétez l’offre avant de la publier.',
          Object.fromEntries(missing.map((f) => [f, ['Champ requis pour publier']])),
        );
      }

      const now = new Date();
      const wasPaused = job.status === 'paused';
      await tx
        .update(jobs)
        .set({
          status: 'open',
          publicSlug: job.publicSlug ?? `${slugify(job.title) || 'offre'}-${randomBytes(4).toString('hex')}`,
          publishedAt: job.publishedAt ?? now,
          openedAt: job.openedAt ?? now,
          version: job.version + 1,
          updatedAt: now,
        })
        .where(eq(jobs.id, jobId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: wasPaused ? 'job.reopened' : 'job.published',
        resourceType: 'job',
        resourceId: jobId,
        requestId,
      });
      return this.loadDto(tx, auth, jobId);
    });
  }

  async pause(auth: AuthContext, jobId: string, requestId: string | null): Promise<JobDto> {
    return this.setStatus(auth, jobId, 'pause', 'paused', 'job.paused', requestId);
  }

  async close(auth: AuthContext, jobId: string, reason: string, requestId: string | null): Promise<JobDto> {
    return this.setStatus(auth, jobId, 'close', 'closed', 'job.closed', requestId, reason);
  }

  async listSources(auth: AuthContext): Promise<SourceDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) =>
      tx
        .select({ id: sources.id, key: sources.key, name: sources.name, category: sources.category })
        .from(sources)
        .where(eq(sources.isActive, true))
        .orderBy(asc(sources.name)),
    );
  }

  private async setStatus(
    auth: AuthContext,
    jobId: string,
    action: 'pause' | 'close',
    status: JobStatus,
    auditAction: 'job.paused' | 'job.closed',
    requestId: string | null,
    reason?: string,
  ): Promise<JobDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      if (job.status === status) return this.loadDto(tx, auth, jobId);
      if (!STATUS_TRANSITIONS[action].includes(job.status)) throw invalidStatus(job.status);
      const now = new Date();
      await tx
        .update(jobs)
        .set({
          status,
          version: job.version + 1,
          updatedAt: now,
          ...(status === 'closed' ? { closedAt: now, closeReason: reason ?? null } : {}),
        })
        .where(eq(jobs.id, jobId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: auditAction,
        resourceType: 'job',
        resourceId: jobId,
        requestId,
      });
      return this.loadDto(tx, auth, jobId);
    });
  }

  /** Le responsable et le Hiring Manager doivent être des membres actifs du tenant. */
  private async assertMembers(tx: Tx, userIds: (string | null | undefined)[]) {
    const ids = [...new Set(userIds.filter((v): v is string => Boolean(v)))];
    if (ids.length === 0) return;
    const rows = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(inArray(memberships.userId, ids), eq(memberships.status, 'active')));
    if (rows.length !== ids.length) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
        hiringManagerId: ['Membre actif de l’espace attendu'],
      });
    }
  }

  async loadDto(tx: Tx, auth: AuthContext, jobId: string): Promise<JobDto> {
    const [row] = await tx
      .select({ job: jobs, ownerName: ownerUser.name, hmName: hmUser.name, tenantSlug: tenants.slug })
      .from(jobs)
      .innerJoin(tenants, eq(tenants.id, jobs.tenantId))
      .leftJoin(ownerUser, eq(ownerUser.id, jobs.ownerId))
      .leftJoin(hmUser, eq(hmUser.id, jobs.hiringManagerId))
      .where(and(eq(jobs.id, jobId), this.access.jobScope(auth)));
    if (!row) throw Errors.notFound();

    const [stages, [active], [hired]] = await Promise.all([
      tx.select().from(jobStages).where(and(eq(jobStages.jobId, jobId), eq(jobStages.isActive, true))).orderBy(asc(jobStages.position)),
      tx
        .select({ n: count() })
        .from(applications)
        .where(and(eq(applications.jobId, jobId), eq(applications.status, 'active'))),
      tx
        .select({ n: count() })
        .from(applications)
        .where(and(eq(applications.jobId, jobId), eq(applications.status, 'hired'))),
    ]);

    const { job } = row;
    return {
      ...this.toSummary(job, row.ownerName, row.hmName, active?.n ?? 0),
      workplaceType: job.workplaceType,
      description: job.description,
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      currency: job.currency,
      salaryPeriod: job.salaryPeriod,
      publicSlug: job.publicSlug,
      publicUrl: job.publicSlug ? `${this.config.WEB_ORIGIN}/careers/${row.tenantSlug}/${job.publicSlug}` : null,
      closedAt: job.closedAt?.toISOString() ?? null,
      closeReason: job.closeReason,
      closeReasonCode: job.closeReasonCode,
      openings: job.openings,
      hired: hired?.n ?? 0,
      createdAt: job.createdAt.toISOString(),
      version: job.version,
      stages: stages.map(toStageDto),
      missingForPublish: missingForPublish(job),
    };
  }

  private toSummary(
    job: typeof jobs.$inferSelect,
    ownerName: string | null,
    hmName: string | null,
    activeApplications: number,
  ): JobSummaryDto {
    return {
      id: job.id,
      title: job.title,
      department: job.department,
      location: job.location,
      employmentType: job.employmentType,
      status: job.status,
      owner: job.ownerId && ownerName ? { id: job.ownerId, name: ownerName } : null,
      hiringManager: job.hiringManagerId && hmName ? { id: job.hiringManagerId, name: hmName } : null,
      activeApplications,
      publishedAt: job.publishedAt?.toISOString() ?? null,
      updatedAt: job.updatedAt.toISOString(),
    };
  }
}
