import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type {
  ArchivedCandidateDto,
  CandidatePrivacyDto,
  PrivacyNoticeDto,
  PrivacyOverviewDto,
  PrivacySettingsDto,
  PrivacySettingsInput,
  RetentionTaskDto,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type DbExecutor, type Tx } from '../db/db.service';
import {
  applications,
  candidatePrivacyRecords,
  candidates,
  jobs,
  privacyNotices,
  privacySettings,
  retentionTasks,
  tenants,
  users,
} from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { DEFAULT_PRIVACY_NOTICE_VERSION, defaultPrivacyNotice } from '../recruiting/defaults';
import { AnonymizationService } from './anonymization.service';

export const DEFAULT_PRIVACY_SETTINGS: Omit<PrivacySettingsDto, 'updatedAt'> = {
  activeGraceDays: 30,
  archiveYears: 5,
  poolMonths: 24,
  hiredMonths: 6,
  purgeMode: 'review',
  requestDueDays: 30,
  version: 0,
};

const name = (c: { firstName: string; lastName: string }) => `${c.firstName} ${c.lastName}`;

/**
 * Information, conservation et archivage (US-11.1, US-11.3). Le rôle « Privacy
 * Admin » du PRD est porté par l'Admin du tenant (`privacy.manage`) ; le
 * Recruteur consulte l'état RGPD et informe les candidats (`privacy.read`).
 */
@Injectable()
export class PrivacyService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly anonymization: AnonymizationService,
  ) {}

  // ─── Notice d'information ─────────────────────────────────────────────────

  /** Notice en vigueur : la dernière publiée, sinon la notice par défaut. */
  async currentNotice(tx: DbExecutor, tenantId: string, organizationName: string): Promise<PrivacyNoticeDto> {
    const [row] = await tx
      .select({ notice: privacyNotices, by: users.name })
      .from(privacyNotices)
      .leftJoin(users, eq(users.id, privacyNotices.publishedBy))
      .where(eq(privacyNotices.tenantId, tenantId))
      .orderBy(desc(privacyNotices.version))
      .limit(1);
    if (!row) {
      return { version: 0, reference: DEFAULT_PRIVACY_NOTICE_VERSION, body: defaultPrivacyNotice(organizationName), publishedAt: null, publishedBy: null, isDefault: true };
    }
    return {
      version: row.notice.version,
      reference: `v${row.notice.version}`,
      body: row.notice.body,
      publishedAt: row.notice.publishedAt.toISOString(),
      publishedBy: row.by,
      isDefault: false,
    };
  }

  async notice(auth: AuthContext): Promise<PrivacyNoticeDto & { history: { version: number; publishedAt: string; publishedBy: string | null }[] }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const org = await this.orgName(tx, auth.tenantId);
      const history = await tx
        .select({ version: privacyNotices.version, publishedAt: privacyNotices.publishedAt, by: users.name })
        .from(privacyNotices)
        .leftJoin(users, eq(users.id, privacyNotices.publishedBy))
        .orderBy(desc(privacyNotices.version));
      return {
        ...(await this.currentNotice(tx, auth.tenantId, org)),
        history: history.map((h) => ({ version: h.version, publishedAt: h.publishedAt.toISOString(), publishedBy: h.by })),
      };
    });
  }

  /** Publication d'une nouvelle version : les versions précédentes restent consultables (append-only). */
  async publishNotice(auth: AuthContext, body: string, requestId: string | null): Promise<PrivacyNoticeDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`notice:${auth.tenantId}`}))`);
      const [last] = await tx.select({ v: sql<number>`coalesce(max(${privacyNotices.version}), 0)::int` }).from(privacyNotices);
      const version = (last?.v ?? 0) + 1;
      await tx.insert(privacyNotices).values({ id: newId(), tenantId: auth.tenantId, version, body, publishedBy: auth.userId });
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy_notice.published', resourceType: 'privacy_notice', resourceId: null, metadata: { version }, requestId });
      return this.currentNotice(tx, auth.tenantId, await this.orgName(tx, auth.tenantId));
    });
  }

  // ─── Politique de conservation ────────────────────────────────────────────

  async loadSettings(tx: DbExecutor, tenantId: string) {
    const [row] = await tx.select().from(privacySettings).where(eq(privacySettings.tenantId, tenantId));
    return row ?? null;
  }

  async settings(auth: AuthContext): Promise<PrivacySettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => settingsDto(await this.loadSettings(tx, auth.tenantId)));
  }

  async updateSettings(auth: AuthContext, input: PrivacySettingsInput, requestId: string | null): Promise<PrivacySettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.loadSettings(tx, auth.tenantId);
      const currentVersion = current?.version ?? 0;
      if (currentVersion !== input.version) throw Errors.conflict({ version: currentVersion });
      const { version: _v, ...values } = input;
      const next = { ...values, version: currentVersion + 1, updatedBy: auth.userId, updatedAt: new Date() };
      await tx.insert(privacySettings).values({ tenantId: auth.tenantId, ...next }).onConflictDoUpdate({ target: privacySettings.tenantId, set: next });
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy_settings.updated', resourceType: 'tenant', resourceId: auth.tenantId, metadata: { ...values, version: next.version }, requestId });
      return settingsDto(await this.loadSettings(tx, auth.tenantId));
    });
  }

  // ─── Vue d'ensemble ───────────────────────────────────────────────────────

  async overview(auth: AuthContext): Promise<PrivacyOverviewDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { rows } = await tx.execute<Record<string, number>>(sql`
        SELECT
          count(*) FILTER (WHERE archived_at IS NULL AND anonymized_at IS NULL)::int AS active,
          count(*) FILTER (WHERE archived_at IS NULL AND anonymized_at IS NULL AND pool_until > now())::int AS pool,
          count(*) FILTER (WHERE archived_at IS NOT NULL AND anonymized_at IS NULL)::int AS archived,
          count(*) FILTER (WHERE anonymized_at IS NOT NULL)::int AS anonymized,
          count(*) FILTER (WHERE legal_hold_reason IS NOT NULL)::int AS legal_holds
        FROM candidates WHERE merged_into_id IS NULL`);
      const toInform = await this.toInform(tx);
      const [extra] = (
        await tx.execute<{ tasks: number; open: number; overdue: number }>(sql`
          SELECT (SELECT count(*)::int FROM retention_tasks WHERE status = 'pending') AS tasks,
                 (SELECT count(*)::int FROM privacy_requests WHERE status IN ('received', 'verified')) AS open,
                 (SELECT count(*)::int FROM privacy_requests WHERE status IN ('received', 'verified') AND due_at < now()) AS overdue`)
      ).rows;
      const holds = await tx
        .select({ id: candidates.id, firstName: candidates.firstName, lastName: candidates.lastName, reason: candidates.legalHoldReason, since: candidates.legalHoldAt })
        .from(candidates)
        .where(isNotNull(candidates.legalHoldReason))
        .orderBy(asc(candidates.legalHoldAt));
      const settings = await this.loadSettings(tx, auth.tenantId);
      const c = rows[0]!;
      return {
        counts: {
          active: c.active!,
          pool: c.pool!,
          archived: c.archived!,
          anonymized: c.anonymized!,
          legalHolds: c.legal_holds!,
          toInform: toInform.length,
          overdueToInform: toInform.filter((t) => t.overdue).length,
          pendingTasks: extra?.tasks ?? 0,
          openRequests: extra?.open ?? 0,
          overdueRequests: extra?.overdue ?? 0,
        },
        toInform: toInform.slice(0, 50),
        legalHolds: holds.map((h) => ({ candidateId: h.id, name: name(h), reason: h.reason!, since: h.since!.toISOString() })),
        lastRun: settings?.lastRunAt ? { at: settings.lastRunAt.toISOString(), summary: settings.lastRunSummary ?? {} } : null,
      };
    });
  }

  /** Candidats dont la dernière trace de collecte est « à informer » (collecte indirecte). */
  private async toInform(tx: Tx) {
    const { rows } = await tx.execute<{ id: string; first_name: string; last_name: string; source: string; due: Date | null }>(sql`
      SELECT c.id, c.first_name, c.last_name, r.collection_source AS source, r.info_due_at AS due
      FROM candidates c
      JOIN LATERAL (SELECT * FROM candidate_privacy_records p WHERE p.candidate_id = "c"."id" ORDER BY p.created_at DESC, p.id DESC LIMIT 1) r ON true
      WHERE r.info_status = 'to_inform' AND c.anonymized_at IS NULL AND c.merged_into_id IS NULL
      ORDER BY r.info_due_at ASC NULLS LAST`);
    const now = Date.now();
    return rows.map((r) => ({
      candidateId: r.id,
      name: `${r.first_name} ${r.last_name}`,
      source: r.source,
      dueAt: r.due ? new Date(r.due).toISOString() : null,
      overdue: r.due ? new Date(r.due).getTime() < now : false,
    }));
  }

  // ─── Fiche candidat ───────────────────────────────────────────────────────

  async candidatePrivacy(auth: AuthContext, candidateId: string): Promise<CandidatePrivacyDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => this.candidateState(tx, candidateId));
  }

  private async candidateState(tx: Tx, candidateId: string): Promise<CandidatePrivacyDto> {
    const [c] = await tx.select().from(candidates).where(and(eq(candidates.id, candidateId), isNull(candidates.mergedIntoId)));
    if (!c) throw Errors.notFound();
    const [record] = await tx
      .select()
      .from(candidatePrivacyRecords)
      .where(eq(candidatePrivacyRecords.candidateId, candidateId))
      .orderBy(desc(candidatePrivacyRecords.createdAt), desc(candidatePrivacyRecords.id))
      .limit(1);
    const state = c.anonymizedAt ? 'anonymized' : c.archivedAt ? 'archived' : c.poolUntil && c.poolUntil > new Date() ? 'pool' : 'active';
    return {
      state,
      poolUntil: c.poolUntil?.toISOString() ?? null,
      legalHold: c.legalHoldReason ? { reason: c.legalHoldReason, since: c.legalHoldAt!.toISOString() } : null,
      restricted: Boolean(c.restrictedAt),
      infoStatus: record?.infoStatus ?? null,
      infoDueAt: record?.infoDueAt?.toISOString() ?? null,
      noticeVersion: record?.noticeVersion ?? null,
      poolConsent: record?.poolConsent ?? false,
    };
  }

  /**
   * Information d'un candidat collecté indirectement (US-11.1) : envoi de la
   * notice en vigueur, puis nouvelle trace « informé » avec sa version.
   */
  async inform(auth: AuthContext, candidateId: string, requestId: string | null): Promise<CandidatePrivacyDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [c] = await tx.select().from(candidates).where(and(eq(candidates.id, candidateId), isNull(candidates.mergedIntoId)));
      if (!c || c.anonymizedAt) throw Errors.notFound();
      if (!c.email) throw new AppError(422, 'NO_EMAIL', 'Ajoutez une adresse email au profil pour pouvoir informer le candidat.');
      const org = await this.orgName(tx, auth.tenantId);
      const notice = await this.currentNotice(tx, auth.tenantId, org);
      const [previous] = await tx
        .select()
        .from(candidatePrivacyRecords)
        .where(eq(candidatePrivacyRecords.candidateId, candidateId))
        .orderBy(desc(candidatePrivacyRecords.createdAt))
        .limit(1);
      await this.outbox.enqueue(tx, auth.tenantId, {
        type: 'email.privacy_notice',
        payload: { to: c.email, firstName: c.firstName, organizationName: org, notice: notice.body },
      });
      await tx.insert(candidatePrivacyRecords).values({
        id: newId(),
        tenantId: auth.tenantId,
        candidateId,
        applicationId: previous?.applicationId ?? null,
        collectionSource: previous?.collectionSource ?? 'manual',
        infoStatus: 'informed',
        noticeVersion: notice.reference,
        noticeAt: new Date(),
        poolConsent: previous?.poolConsent ?? false,
        createdBy: auth.userId,
      });
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.candidate_informed', resourceType: 'candidate', resourceId: candidateId, metadata: { noticeVersion: notice.reference }, requestId });
      return this.candidateState(tx, candidateId);
    });
  }

  async setLegalHold(auth: AuthContext, candidateId: string, reason: string, requestId: string | null): Promise<CandidatePrivacyDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const updated = await tx
        .update(candidates)
        .set({ legalHoldReason: reason, legalHoldAt: new Date(), updatedAt: new Date() })
        .where(and(eq(candidates.id, candidateId), isNull(candidates.anonymizedAt), isNull(candidates.mergedIntoId)))
        .returning({ id: candidates.id });
      if (!updated.length) throw Errors.notFound();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.legal_hold_set', resourceType: 'candidate', resourceId: candidateId, metadata: {}, requestId });
      return this.candidateState(tx, candidateId);
    });
  }

  async releaseLegalHold(auth: AuthContext, candidateId: string, requestId: string | null): Promise<CandidatePrivacyDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const updated = await tx
        .update(candidates)
        .set({ legalHoldReason: null, legalHoldAt: null, updatedAt: new Date() })
        .where(and(eq(candidates.id, candidateId), isNotNull(candidates.legalHoldReason)))
        .returning({ id: candidates.id });
      if (!updated.length) throw Errors.notFound();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy.legal_hold_released', resourceType: 'candidate', resourceId: candidateId, requestId });
      return this.candidateState(tx, candidateId);
    });
  }

  // ─── Archive probatoire ──────────────────────────────────────────────────

  /** Recherche dans l'archive : noms seulement, le contenu exige un motif. */
  async searchArchive(auth: AuthContext, q: string | undefined): Promise<{ id: string; name: string; archivedAt: string }[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const term = q?.trim();
      const rows = await tx
        .select({ id: candidates.id, firstName: candidates.firstName, lastName: candidates.lastName, archivedAt: candidates.archivedAt })
        .from(candidates)
        .where(
          and(
            isNotNull(candidates.archivedAt),
            isNull(candidates.anonymizedAt),
            isNull(candidates.mergedIntoId),
            term ? or(ilike(candidates.firstName, `%${term}%`), ilike(candidates.lastName, `%${term}%`), ilike(candidates.email, `%${term}%`)) : undefined,
          ),
        )
        .orderBy(desc(candidates.archivedAt))
        .limit(50);
      return rows.map((r) => ({ id: r.id, name: name(r), archivedAt: r.archivedAt!.toISOString() }));
    });
  }

  /** Consultation d'un dossier archivé : motif obligatoire, tracée dans l'audit. */
  async openArchive(auth: AuthContext, candidateId: string, reason: string, requestId: string | null): Promise<ArchivedCandidateDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [c] = await tx
        .select()
        .from(candidates)
        .where(and(eq(candidates.id, candidateId), isNotNull(candidates.archivedAt), isNull(candidates.anonymizedAt)));
      if (!c) throw Errors.notFound();
      const apps = await tx
        .select({ jobTitle: jobs.title, status: applications.status, closedAt: applications.closedAt, outcomeReason: applications.outcomeReason })
        .from(applications)
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .where(eq(applications.candidateId, candidateId))
        .orderBy(desc(applications.appliedAt));
      const settings = settingsDto(await this.loadSettings(tx, auth.tenantId));
      const lastClose = apps.map((a) => a.closedAt).filter((d): d is Date => Boolean(d)).sort((a, b) => +b - +a)[0] ?? c.archivedAt!;
      const retainUntil = new Date(lastClose);
      retainUntil.setUTCFullYear(retainUntil.getUTCFullYear() + settings.archiveYears);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'archive.accessed', resourceType: 'candidate', resourceId: candidateId, metadata: { reason }, requestId });
      return {
        id: c.id,
        name: name(c),
        archivedAt: c.archivedAt!.toISOString(),
        applications: apps.map((a) => ({ ...a, closedAt: a.closedAt?.toISOString() ?? null })),
        retainUntil: retainUntil.toISOString(),
      };
    });
  }

  // ─── Échéances de conservation ───────────────────────────────────────────

  async tasks(auth: AuthContext): Promise<RetentionTaskDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rows = await tx
        .select({ task: retentionTasks, c: { id: candidates.id, firstName: candidates.firstName, lastName: candidates.lastName, hold: candidates.legalHoldReason } })
        .from(retentionTasks)
        .innerJoin(candidates, eq(candidates.id, retentionTasks.candidateId))
        .where(eq(retentionTasks.status, 'pending'))
        .orderBy(asc(retentionTasks.dueAt));
      return rows.map(({ task, c }) => ({
        id: task.id,
        kind: task.kind,
        dueAt: task.dueAt.toISOString(),
        status: task.status,
        candidate: { id: c.id, name: name(c), legalHold: Boolean(c.hold) },
        note: task.note,
        createdAt: task.createdAt.toISOString(),
      }));
    });
  }

  /** Revue d'une échéance : anonymisation validée par le Privacy Admin. */
  async resolveTask(auth: AuthContext, taskId: string, requestId: string | null): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const [task] = await tx.select().from(retentionTasks).where(and(eq(retentionTasks.id, taskId), eq(retentionTasks.status, 'pending'))).for('update');
      if (!task) throw Errors.notFound();
      await this.anonymization.anonymize(tx, { tenantId: auth.tenantId, candidateId: task.candidateId, actorId: auth.userId, reason: `retention:${task.kind}`, requestId });
      await tx
        .update(retentionTasks)
        .set({ status: 'done', resolvedBy: auth.userId, resolvedAt: new Date() })
        .where(eq(retentionTasks.candidateId, task.candidateId));
    });
  }

  /** Report documenté (ex. procédure en cours) : la tâche est écartée, la raison tracée. */
  async dismissTask(auth: AuthContext, taskId: string, reason: string, requestId: string | null): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const updated = await tx
        .update(retentionTasks)
        .set({ status: 'dismissed', note: reason, resolvedBy: auth.userId, resolvedAt: new Date() })
        .where(and(eq(retentionTasks.id, taskId), eq(retentionTasks.status, 'pending')))
        .returning({ candidateId: retentionTasks.candidateId, kind: retentionTasks.kind });
      if (!updated.length) throw Errors.notFound();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'retention.task.dismissed', resourceType: 'candidate', resourceId: updated[0]!.candidateId, metadata: { kind: updated[0]!.kind, reason }, requestId });
    });
  }

  async orgName(tx: DbExecutor, tenantId: string): Promise<string> {
    const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.name ?? '';
  }
}

export function settingsDto(row: typeof privacySettings.$inferSelect | null): PrivacySettingsDto {
  if (!row) return { ...DEFAULT_PRIVACY_SETTINGS, updatedAt: null };
  return {
    activeGraceDays: row.activeGraceDays,
    archiveYears: row.archiveYears,
    poolMonths: row.poolMonths,
    hiredMonths: row.hiredMonths,
    purgeMode: row.purgeMode,
    requestDueDays: row.requestDueDays,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}
