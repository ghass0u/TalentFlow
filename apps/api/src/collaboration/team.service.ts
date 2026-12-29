import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type { Role, ScorecardTemplateDto, TeamMemberDto, UpdateScorecardTemplateInput } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { jobs, jobTeamMembers, memberships, scorecardTemplates, users } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from '../recruiting/access';
import { currentScorecardTemplate } from './defaults';
import { normalizeCriterion, type ScorecardCriterion } from '@talentflow/shared';

const keyFrom = (label: string) =>
  label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'critere';

/** Équipe de l'offre (US-06.1) et grille d'évaluation (US-06.2). */
@Injectable()
export class TeamService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async list(auth: AuthContext, jobId: string): Promise<TeamMemberDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getJob(tx, auth, jobId);
      return this.load(tx, jobId);
    });
  }

  async add(auth: AuthContext, jobId: string, userId: string, requestId: string | null): Promise<TeamMemberDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      const [member] = await tx
        .select({ name: users.name, email: users.email, status: memberships.status })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.userId, userId));
      if (!member || member.status !== 'active') {
        throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', { userId: ['Membre actif de l’espace attendu'] });
      }
      const inserted = await tx
        .insert(jobTeamMembers)
        .values({ id: newId(), tenantId: auth.tenantId, jobId, userId, addedBy: auth.userId })
        .onConflictDoNothing()
        .returning({ id: jobTeamMembers.id });
      if (inserted.length > 0) {
        const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, auth.userId));
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'job.team_member_added',
          resourceType: 'job',
          resourceId: jobId,
          metadata: { userId },
          requestId,
        });
        // Notification à la première assignation uniquement (un ajout répété ne renvoie rien).
        if (userId !== auth.userId) {
          await this.outbox.enqueue(tx, auth.tenantId, {
            type: 'email.team_assignment',
            payload: { to: member.email, name: member.name, jobTitle: job.title, jobId, addedBy: actor?.name ?? 'Un membre' },
          });
        }
      }
      return this.load(tx, jobId);
    });
  }

  async remove(auth: AuthContext, jobId: string, userId: string, requestId: string | null): Promise<TeamMemberDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      const deleted = await tx
        .delete(jobTeamMembers)
        .where(and(eq(jobTeamMembers.jobId, jobId), eq(jobTeamMembers.userId, userId)))
        .returning({ id: jobTeamMembers.id });
      if (deleted.length === 0) throw Errors.notFound();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'job.team_member_removed',
        resourceType: 'job',
        resourceId: jobId,
        metadata: { userId },
        requestId,
      });
      return this.load(tx, jobId);
    });
  }

  async getScorecardTemplate(auth: AuthContext, jobId: string): Promise<ScorecardTemplateDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId);
      return this.templateDto(tx, auth.tenantId, job);
    });
  }

  /** Nouvelle version de la grille : les évaluations déjà commencées gardent la leur. */
  async updateScorecardTemplate(
    auth: AuthContext,
    jobId: string,
    input: UpdateScorecardTemplateInput,
    requestId: string | null,
  ): Promise<ScorecardTemplateDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId, { forUpdate: true });
      const current = await currentScorecardTemplate(tx, auth.tenantId, jobId);
      const used = new Set<string>();
      const criteria: ScorecardCriterion[] = input.criteria.map((c) => {
        let key = c.key ?? keyFrom(c.label);
        for (let i = 2; used.has(key); i++) key = `${keyFrom(c.label).slice(0, 28)}_${i}`;
        used.add(key);
        return { key, label: c.label, definition: c.definition, required: c.required, evidence: c.evidence ?? '', stage: c.stage ?? 'both' };
      });
      const unchanged = JSON.stringify(criteria) === JSON.stringify((current.criteria as ScorecardCriterion[]).map(normalizeCriterion));
      if (!unchanged) {
        await tx.insert(scorecardTemplates).values({
          id: newId(),
          tenantId: auth.tenantId,
          jobId,
          version: current.version + 1,
          criteria,
          createdBy: auth.userId,
        });
      }
      await tx.update(jobs).set({ hideFeedbackUntilSubmitted: input.hideFeedbackUntilSubmitted, updatedAt: new Date() }).where(eq(jobs.id, jobId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'scorecard_template.updated',
        resourceType: 'job',
        resourceId: jobId,
        metadata: { version: unchanged ? current.version : current.version + 1, criteria: criteria.length, hideFeedbackUntilSubmitted: input.hideFeedbackUntilSubmitted },
        requestId,
      });
      return this.templateDto(tx, auth.tenantId, { ...job, hideFeedbackUntilSubmitted: input.hideFeedbackUntilSubmitted });
    });
  }

  private async templateDto(tx: Tx, tenantId: string, job: typeof jobs.$inferSelect): Promise<ScorecardTemplateDto> {
    const t = await currentScorecardTemplate(tx, tenantId, job.id);
    return { id: t.id, version: t.version, criteria: (t.criteria as ScorecardCriterion[]).map(normalizeCriterion), hideFeedbackUntilSubmitted: job.hideFeedbackUntilSubmitted };
  }

  private async load(tx: Tx, jobId: string): Promise<TeamMemberDto[]> {
    const rows = await tx
      .select({ userId: jobTeamMembers.userId, name: users.name, email: users.email, role: memberships.role, addedAt: jobTeamMembers.createdAt })
      .from(jobTeamMembers)
      .innerJoin(users, eq(users.id, jobTeamMembers.userId))
      .innerJoin(memberships, eq(memberships.userId, jobTeamMembers.userId))
      .where(eq(jobTeamMembers.jobId, jobId))
      .orderBy(asc(jobTeamMembers.createdAt));
    return rows.map((r) => ({ ...r, role: r.role as Role, addedAt: r.addedAt.toISOString() }));
  }
}
