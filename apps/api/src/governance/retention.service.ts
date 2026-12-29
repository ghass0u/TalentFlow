import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { RetentionTaskKind } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { privacySettings, retentionTasks, tenants } from '../db/schema';
import { AnonymizationService } from './anonymization.service';
import { NotificationsService } from './notifications.service';
import { PrivacyService, settingsDto } from './privacy.service';

export interface RetentionSummary extends Record<string, number> {
  applicationsArchived: number;
  candidatesArchived: number;
  poolScheduled: number;
  tasksCreated: number;
  anonymized: number;
  skippedLegalHold: number;
}

/**
 * Traitement de conservation (US-11.3), exécuté chaque jour par le planificateur :
 * 1. candidatures non retenues closes depuis plus que le délai de grâce → archive ;
 * 2. candidat sans candidature active ni vivier en cours → archive (accès restreint) ;
 * 3. vivier consenti sans échéance → échéance = dernier contact + durée ;
 * 4. échéances atteintes (vivier, archive, embauche) → tâche de revue ou, en mode
 *    automatique, anonymisation. Un gel légal suspend toujours la purge.
 * Idempotent : relancer le traitement ne refait rien de ce qui est déjà fait.
 */
@Injectable()
export class RetentionService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly privacy: PrivacyService,
    private readonly anonymization: AnonymizationService,
    private readonly notifications: NotificationsService,
  ) {}

  async runAll(now = new Date()): Promise<void> {
    const all = await this.db.system.select({ id: tenants.id }).from(tenants);
    for (const t of all) await this.run(t.id, null, now);
  }

  async run(tenantId: string, actorId: string | null, now = new Date()): Promise<RetentionSummary> {
    return this.db.withTenant(tenantId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`retention:${tenantId}`}))`);
      const s = settingsDto(await this.privacy.loadSettings(tx, tenantId));
      const summary: RetentionSummary = { applicationsArchived: 0, candidatesArchived: 0, poolScheduled: 0, tasksCreated: 0, anonymized: 0, skippedLegalHold: 0 };
      const graceCutoff = new Date(now.getTime() - s.activeGraceDays * 86_400_000);

      summary.applicationsArchived = (
        await tx.execute(sql`
          UPDATE applications SET archived_at = ${now}, updated_at = ${now}
          WHERE archived_at IS NULL AND status IN ('rejected', 'withdrawn') AND closed_at < ${graceCutoff}`)
      ).rowCount ?? 0;

      // Vivier consenti (dernière trace) sans échéance : dernier contact + durée de vivier.
      summary.poolScheduled = (
        await tx.execute(sql`
          UPDATE candidates c SET pool_until = (
              SELECT greatest(c.created_at, coalesce(max(a.closed_at), max(a.applied_at), c.created_at))
              FROM applications a WHERE a.candidate_id = "c"."id"
            ) + make_interval(months => ${s.poolMonths})
          WHERE c.pool_until IS NULL AND c.anonymized_at IS NULL AND c.merged_into_id IS NULL
            AND (SELECT p.pool_consent FROM candidate_privacy_records p WHERE p.candidate_id = "c"."id"
                 ORDER BY p.created_at DESC, p.id DESC LIMIT 1) IS TRUE`)
      ).rowCount ?? 0;

      summary.candidatesArchived = (
        await tx.execute(sql`
          UPDATE candidates c SET archived_at = ${now}, updated_at = ${now}
          WHERE c.archived_at IS NULL AND c.anonymized_at IS NULL AND c.merged_into_id IS NULL
            AND c.created_at < ${graceCutoff}
            AND (c.pool_until IS NULL OR c.pool_until <= ${now})
            AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = "c"."id" AND a.archived_at IS NULL)`)
      ).rowCount ?? 0;

      const due = await this.dueCandidates(tx, s, now);
      for (const d of due) {
        if (d.legal_hold) {
          summary.skippedLegalHold++;
          continue;
        }
        if (s.purgeMode === 'automatic') {
          await this.anonymization.anonymize(tx, { tenantId, candidateId: d.id, actorId, reason: `retention:${d.kind}` });
          summary.anonymized++;
        } else {
          const inserted = await tx
            .insert(retentionTasks)
            .values({ id: newId(), tenantId, candidateId: d.id, kind: d.kind, dueAt: new Date(d.due_at) })
            .onConflictDoNothing()
            .returning({ id: retentionTasks.id });
          summary.tasksCreated += inserted.length;
        }
      }

      if (summary.tasksCreated > 0) {
        const day = now.toISOString().slice(0, 10);
        for (const userId of await this.notifications.admins(tx, tenantId)) {
          await this.notifications.create(tx, {
            tenantId,
            userId,
            type: 'retention.tasks',
            title: `${summary.tasksCreated} échéance(s) de conservation à traiter`,
            body: 'Validez l’anonymisation ou documentez la raison de conserver.',
            link: '/app/settings/privacy?tab=tasks',
            dedupeKey: `retention:${day}`,
          });
        }
      }
      await tx
        .insert(privacySettings)
        .values({ tenantId, lastRunAt: now, lastRunSummary: summary })
        .onConflictDoUpdate({ target: privacySettings.tenantId, set: { lastRunAt: now, lastRunSummary: summary } });
      await this.audit.record(tx, { tenantId, actorId, action: 'retention.job.executed', resourceType: 'tenant', resourceId: tenantId, metadata: { ...summary, mode: s.purgeMode } });
      return summary;
    });
  }

  /** Candidats arrivés à échéance, avec le motif le plus ancien. */
  private async dueCandidates(tx: Tx, s: ReturnType<typeof settingsDto>, now: Date) {
    const { rows } = await tx.execute<{ id: string; kind: RetentionTaskKind; due_at: Date; legal_hold: boolean }>(sql`
      WITH last_close AS (
        SELECT a.candidate_id, max(coalesce(a.closed_at, a.updated_at)) AS closed,
               bool_or(a.status = 'hired') AS hired, bool_or(a.status = 'active') AS active
        FROM applications a GROUP BY a.candidate_id
      )
      SELECT c.id, x.kind, x.due_at, c.legal_hold_reason IS NOT NULL AS legal_hold
      FROM candidates c
      LEFT JOIN last_close l ON l.candidate_id = "c"."id"
      CROSS JOIN LATERAL (VALUES
        ('pool_expired', c.pool_until),
        ('archive_expired', CASE WHEN c.archived_at IS NOT NULL AND NOT coalesce(l.hired, false)
                                 THEN greatest(c.archived_at, coalesce(l.closed, c.archived_at)) + make_interval(years => ${s.archiveYears}) END),
        ('hired_expired', CASE WHEN l.hired AND NOT l.active THEN l.closed + make_interval(months => ${s.hiredMonths}) END)
      ) AS x(kind, due_at)
      WHERE c.anonymized_at IS NULL AND c.merged_into_id IS NULL AND x.due_at IS NOT NULL AND x.due_at <= ${now}
        AND NOT (x.kind = 'pool_expired' AND EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = "c"."id" AND a.status = 'active'))
      ORDER BY x.due_at`);
    const seen = new Set<string>();
    return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  }
}
