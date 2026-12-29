import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import {
  AUTOMATION_DAILY_QUOTA,
  renderTemplate,
  STAGE_CATEGORY_LABELS,
  type AutomationAction,
  type AutomationRuleDto,
  type AutomationRuleInput,
  type AutomationRunDto,
  type AutomationTrigger,
  type ReminderSettingsDto,
  type ReminderSettingsInput,
  type StageCategory,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import {
  applications,
  automationRules,
  automationRuns,
  candidates,
  candidateTags,
  emailTemplates,
  jobs,
  jobStages,
  jobTeamMembers,
  reminderSettings,
  sources,
  tags,
} from '../db/schema';
import { EmailsService } from '../collaboration/emails.service';
import { OutboxProcessor } from '../outbox/outbox.processor';
import { OutboxService, type OutboxMessage } from '../outbox/outbox.service';
import { normalizeTag } from '../recruiting/candidates.service';
import { NotificationsService } from './notifications.service';

type RuleRow = typeof automationRules.$inferSelect;

const EVENT_TRIGGERS: Record<string, AutomationTrigger> = {
  'event.application_created': 'application.created',
  'event.application_stage_changed': 'application.stage_entered',
  'event.interview_scheduled': 'interview.scheduled',
};

export const DEFAULT_REMINDER_SETTINGS: ReminderSettingsDto = {
  enabled: true,
  delayHours: 24,
  businessDaysOnly: true,
  intervalHours: 24,
  maxReminders: 3,
  sendEmail: false,
};

/**
 * Automatisations déterministes (US-10.1). Une règle = un déclencheur, des
 * conditions et une action autorisée. Garde-fous :
 * - aucune action ne déplace, ne rejette ni ne classe une candidature ;
 * - les actions ne produisent pas d'événement métier : aucune boucle possible ;
 * - une exécution par règle et par événement (contrainte unique) ;
 * - la règle est relue au moment d'exécuter : désactivée ou modifiée = ignorée ;
 * - quota quotidien par tenant ; limitation RGPD respectée.
 */
@Injectable()
export class AutomationsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly processor: OutboxProcessor,
    private readonly emails: EmailsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.processor.register('event.', (tx, tenantId, message, eventId) => this.match(tx, tenantId, message, eventId));
    this.processor.register('automation.execute', async (_tx, tenantId, message) => {
      if (message.type === 'automation.execute' && tenantId) await this.execute(tenantId, message.payload.runId);
    });
  }

  // ─── Règles ────────────────────────────────────────────────────────────────

  async list(auth: AuthContext): Promise<AutomationRuleDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rules = await tx.select().from(automationRules).orderBy(desc(automationRules.updatedAt));
      const stats = (
        await tx.execute<{ rule_id: string; status: string; n: number; last: Date | null }>(sql`
          SELECT rule_id, status, count(*)::int AS n, max(created_at) AS last FROM automation_runs GROUP BY rule_id, status`)
      ).rows;
      return rules.map((r) => toDto(r, stats.filter((s) => s.rule_id === r.id)));
    });
  }

  async create(auth: AuthContext, input: AutomationRuleInput, requestId: string | null): Promise<AutomationRuleDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const id = newId();
      const [row] = await tx
        .insert(automationRules)
        .values({ id, tenantId: auth.tenantId, ...input, createdBy: auth.userId, updatedBy: auth.userId })
        .returning();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'automation_rule.created', resourceType: 'automation_rule', resourceId: id, metadata: { trigger: input.trigger, action: input.action.type }, requestId });
      return toDto(row!, []);
    });
  }

  /** Toute modification crée une nouvelle version ; une règle active reste active si elle reste valide. */
  async update(auth: AuthContext, id: string, input: AutomationRuleInput & { version: number }, requestId: string | null): Promise<AutomationRuleDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.load(tx, id, true);
      if (current.version !== input.version) throw Errors.conflict({ version: current.version });
      const { version: _v, ...changes } = input;
      if (current.status === 'active') await this.validate(tx, changes);
      const [row] = await tx
        .update(automationRules)
        .set({ ...changes, version: current.version + 1, updatedBy: auth.userId, updatedAt: new Date() })
        .where(eq(automationRules.id, id))
        .returning();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'automation_rule.updated', resourceType: 'automation_rule', resourceId: id, metadata: { version: row!.version }, requestId });
      return toDto(row!, []);
    });
  }

  async activate(auth: AuthContext, id: string, requestId: string | null): Promise<AutomationRuleDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.load(tx, id, true);
      await this.validate(tx, {
        name: current.name,
        trigger: current.trigger as AutomationTrigger,
        conditions: current.conditions as AutomationRuleInput['conditions'],
        action: current.action as AutomationAction,
        delayMinutes: current.delayMinutes,
      });
      const [row] = await tx
        .update(automationRules)
        .set({ status: 'active', activatedAt: new Date(), updatedBy: auth.userId, updatedAt: new Date() })
        .where(eq(automationRules.id, id))
        .returning();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'automation_rule.activated', resourceType: 'automation_rule', resourceId: id, metadata: { version: row!.version }, requestId });
      return toDto(row!, []);
    });
  }

  /** Désactivation immédiate : les exécutions différées encore en attente seront ignorées. */
  async deactivate(auth: AuthContext, id: string, requestId: string | null): Promise<AutomationRuleDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.load(tx, id, true);
      const [row] = await tx
        .update(automationRules)
        .set({ status: 'inactive', updatedBy: auth.userId, updatedAt: new Date() })
        .where(eq(automationRules.id, id))
        .returning();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'automation_rule.deactivated', resourceType: 'automation_rule', resourceId: id, requestId });
      return toDto(row!, []);
    });
  }

  async runs(auth: AuthContext, id: string): Promise<AutomationRunDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.load(tx, id);
      const rows = await tx
        .select({ run: automationRuns, first: candidates.firstName, last: candidates.lastName })
        .from(automationRuns)
        .leftJoin(applications, eq(applications.id, automationRuns.applicationId))
        .leftJoin(candidates, eq(candidates.id, applications.candidateId))
        .where(eq(automationRuns.ruleId, id))
        .orderBy(desc(automationRuns.createdAt))
        .limit(50);
      return rows.map(({ run, first, last }) => ({
        id: run.id,
        ruleVersion: run.ruleVersion,
        status: run.status,
        detail: run.detail,
        applicationId: run.applicationId,
        candidateName: first ? `${first} ${last}` : null,
        createdAt: run.createdAt.toISOString(),
        executedAt: run.executedAt?.toISOString() ?? null,
      }));
    });
  }

  // ─── Rappels (US-10.2) : paramètres ───────────────────────────────────────

  async reminderSettings(auth: AuthContext): Promise<ReminderSettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => this.loadReminderSettings(tx, auth.tenantId));
  }

  async loadReminderSettings(tx: Tx, tenantId: string): Promise<ReminderSettingsDto> {
    const [row] = await tx.select().from(reminderSettings).where(eq(reminderSettings.tenantId, tenantId));
    if (!row) return DEFAULT_REMINDER_SETTINGS;
    const { tenantId: _t, updatedBy: _u, updatedAt: _a, ...settings } = row;
    return settings;
  }

  async updateReminderSettings(auth: AuthContext, input: ReminderSettingsInput, requestId: string | null): Promise<ReminderSettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await tx
        .insert(reminderSettings)
        .values({ tenantId: auth.tenantId, ...input, updatedBy: auth.userId })
        .onConflictDoUpdate({ target: reminderSettings.tenantId, set: { ...input, updatedBy: auth.userId, updatedAt: new Date() } });
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'reminder_settings.updated', resourceType: 'tenant', resourceId: auth.tenantId, metadata: { ...input }, requestId });
      return this.loadReminderSettings(tx, auth.tenantId);
    });
  }

  // ─── Moteur ────────────────────────────────────────────────────────────────

  /**
   * Associe un événement métier aux règles actives (transaction de l'outbox,
   * connexion système : filtre explicite par tenant). Chaque correspondance crée
   * une exécution unique, exécutée immédiatement ou après le délai de la règle.
   */
  async match(tx: Tx, tenantId: string | null, message: OutboxMessage, eventId: string): Promise<void> {
    const trigger = EVENT_TRIGGERS[message.type];
    if (!trigger || !tenantId) return;
    const payload = message.payload as { applicationId: string; toStageId?: string; interviewId?: string };
    const rules = await tx
      .select()
      .from(automationRules)
      .where(and(eq(automationRules.tenantId, tenantId), eq(automationRules.status, 'active'), eq(automationRules.trigger, trigger)));
    if (!rules.length) return;

    const [ctx] = await tx
      .select({ jobId: applications.jobId, sourceKey: sources.key })
      .from(applications)
      .leftJoin(sources, eq(sources.id, applications.sourceId))
      .where(and(eq(applications.id, payload.applicationId), eq(applications.tenantId, tenantId)));
    if (!ctx) return;
    let stageCategory: StageCategory | null = null;
    if (payload.toStageId) {
      const [stage] = await tx.select({ category: jobStages.category }).from(jobStages).where(and(eq(jobStages.id, payload.toStageId), eq(jobStages.tenantId, tenantId)));
      stageCategory = stage?.category ?? null;
    }

    for (const rule of rules) {
      const c = rule.conditions;
      if (c.jobId && c.jobId !== ctx.jobId) continue;
      if (c.sourceKey && c.sourceKey !== ctx.sourceKey) continue;
      if (trigger === 'application.stage_entered' && c.stageCategory !== stageCategory) continue;
      const runId = newId();
      const inserted = await tx
        .insert(automationRuns)
        .values({
          id: runId,
          tenantId,
          ruleId: rule.id,
          ruleVersion: rule.version,
          eventId,
          applicationId: payload.applicationId,
          interviewId: payload.interviewId ?? null,
          status: 'scheduled',
        })
        .onConflictDoNothing()
        .returning({ id: automationRuns.id });
      if (!inserted.length) continue; // événement déjà traité pour cette règle
      await this.outbox.enqueue(
        tx,
        tenantId,
        { type: 'automation.execute', payload: { runId } },
        rule.delayMinutes > 0 ? { availableAt: new Date(Date.now() + rule.delayMinutes * 60_000) } : {},
      );
    }
  }

  /** Exécute une exécution planifiée, une seule fois. */
  async execute(tenantId: string, runId: string): Promise<void> {
    await this.db.withTenant(tenantId, async (tx) => {
      const [run] = await tx.select().from(automationRuns).where(eq(automationRuns.id, runId)).for('update');
      if (!run || run.status !== 'scheduled') return;
      const finish = (status: 'executed' | 'skipped' | 'failed', detail: string | null) =>
        tx.update(automationRuns).set({ status, detail, executedAt: new Date() }).where(eq(automationRuns.id, runId));

      const [rule] = await tx.select().from(automationRules).where(eq(automationRules.id, run.ruleId));
      if (!rule || rule.status !== 'active') return finish('skipped', 'Règle désactivée avant l’exécution.');
      if (rule.version !== run.ruleVersion) return finish('skipped', 'Règle modifiée depuis le déclenchement.');

      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const [today] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(automationRuns)
        .where(and(eq(automationRuns.status, 'executed'), gte(automationRuns.executedAt, startOfDay)));
      if ((today?.n ?? 0) >= AUTOMATION_DAILY_QUOTA) return finish('skipped', 'Quota quotidien d’exécutions atteint.');

      const [app] = await tx
        .select({ application: applications, job: jobs, candidate: candidates })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .where(eq(applications.id, run.applicationId!));
      if (!app) return finish('skipped', 'Candidature introuvable.');
      if (app.candidate.restrictedAt) return finish('skipped', 'Traitement limité à la demande du candidat.');
      if (app.candidate.anonymizedAt || app.application.archivedAt) return finish('skipped', 'Dossier archivé ou anonymisé.');

      const action = rule.action as AutomationAction;
      const name = `${app.candidate.firstName} ${app.candidate.lastName}`;
      if (action.type === 'notify') {
        const recipients = new Set<string>();
        if (action.recipients === 'owner' || action.recipients === 'team') if (app.application.ownerId) recipients.add(app.application.ownerId);
        if (action.recipients === 'hiring_manager' || action.recipients === 'team') if (app.job.hiringManagerId) recipients.add(app.job.hiringManagerId);
        if (action.recipients === 'team') {
          const team = await tx.select({ userId: jobTeamMembers.userId }).from(jobTeamMembers).where(eq(jobTeamMembers.jobId, app.job.id));
          team.forEach((m) => recipients.add(m.userId));
        }
        if (!recipients.size) return finish('skipped', 'Aucun destinataire pour cette offre.');
        let sent = 0;
        for (const userId of recipients) {
          const ok = await this.notifications.create(tx, {
            tenantId,
            userId,
            type: 'automation',
            title: await this.notificationTitle(tx, rule.trigger as AutomationTrigger, name, app.job.title, app.application.currentStageId),
            body: `Règle « ${rule.name} »`,
            link: `/app/applications/${app.application.id}`,
            dedupeKey: `run:${runId}`,
          });
          if (ok) sent++;
        }
        return finish(sent ? 'executed' : 'skipped', sent ? `${sent} notification(s)` : 'Destinataires inactifs.');
      }
      if (action.type === 'send_email') {
        const result = await this.emails.queueAutomated(tx, tenantId, app.application.id, action.templateId, { ruleId: rule.id, runId }, run.interviewId);
        return 'blocked' in result ? finish('skipped', result.blocked) : finish('executed', 'Email transmis pour envoi.');
      }
      const normalized = normalizeTag(action.tagLabel);
      await tx.insert(tags).values({ id: newId(), tenantId, label: action.tagLabel, normalized }).onConflictDoNothing({ target: [tags.tenantId, tags.normalized] });
      const [tag] = await tx.select({ id: tags.id }).from(tags).where(eq(tags.normalized, normalized));
      await tx.insert(candidateTags).values({ tenantId, candidateId: app.candidate.id, tagId: tag!.id }).onConflictDoNothing();
      return finish('executed', `Étiquette « ${action.tagLabel} »`);
    });
  }

  private async notificationTitle(tx: Tx, trigger: AutomationTrigger, name: string, jobTitle: string, stageId: string) {
    if (trigger === 'application.created') return `Nouvelle candidature : ${name} — ${jobTitle}`;
    if (trigger === 'interview.scheduled') return `Entretien planifié avec ${name} — ${jobTitle}`;
    const [stage] = await tx.select({ label: jobStages.label }).from(jobStages).where(eq(jobStages.id, stageId));
    return `${name} est à l’étape « ${stage?.label ?? '—'} » — ${jobTitle}`;
  }

  /** Validation avant activation (US-10.1 : action non autorisée ou règle invalide refusée). */
  private async validate(tx: Tx, rule: AutomationRuleInput): Promise<void> {
    const fail = (field: string, message: string) => {
      throw new AppError(422, 'RULE_INVALID', message, { [field]: [message] });
    };
    if (rule.trigger === 'application.stage_entered' && !rule.conditions.stageCategory) fail('conditions.stageCategory', 'Choisissez l’étape qui déclenche la règle.');
    if (rule.trigger !== 'application.stage_entered' && rule.conditions.stageCategory) fail('conditions.stageCategory', 'La condition d’étape ne s’applique qu’au déclencheur « entrée dans une étape ».');
    if (rule.conditions.jobId) {
      const [job] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, rule.conditions.jobId));
      if (!job) fail('conditions.jobId', 'Offre introuvable.');
    }
    if (rule.action.type === 'send_email') {
      if (rule.trigger === 'application.stage_entered' && ['rejected', 'withdrawn'].includes(rule.conditions.stageCategory ?? '')) {
        fail('action.templateId', `Pas d’email automatique à l’étape « ${STAGE_CATEGORY_LABELS[rule.conditions.stageCategory!]} » : ces messages sont relus et envoyés par une personne.`);
      }
      const [template] = await tx.select().from(emailTemplates).where(eq(emailTemplates.id, rule.action.templateId));
      if (!template) fail('action.templateId', 'Modèle introuvable.');
      if (!template!.active) fail('action.templateId', 'Ce modèle est désactivé.');
      const vars = [...renderTemplate(template!.subject, {}).missing, ...renderTemplate(template!.body, {}).missing];
      if (rule.trigger !== 'interview.scheduled' && vars.some((v) => v.startsWith('entretien.'))) {
        fail('action.templateId', 'Ce modèle utilise des informations d’entretien : il ne peut être déclenché que par « Entretien planifié ».');
      }
    }
  }

  private async load(tx: Tx, id: string, forUpdate = false): Promise<RuleRow> {
    const q = tx.select().from(automationRules).where(eq(automationRules.id, id));
    const [row] = forUpdate ? await q.for('update') : await q;
    if (!row) throw Errors.notFound();
    return row;
  }
}

function toDto(r: RuleRow, stats: { status: string; n: number; last: Date | null }[]): AutomationRuleDto {
  const n = (s: string) => stats.find((x) => x.status === s)?.n ?? 0;
  const last = stats.map((s) => s.last).filter((d): d is Date => Boolean(d)).sort((a, b) => +new Date(b) - +new Date(a))[0];
  return {
    id: r.id,
    name: r.name,
    trigger: r.trigger as AutomationTrigger,
    conditions: r.conditions as AutomationRuleDto['conditions'],
    action: r.action as AutomationAction,
    delayMinutes: r.delayMinutes,
    status: r.status,
    version: r.version,
    activatedAt: r.activatedAt?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
    stats: { executed: n('executed'), skipped: n('skipped'), failed: n('failed'), lastRunAt: last ? new Date(last).toISOString() : null },
  };
}
