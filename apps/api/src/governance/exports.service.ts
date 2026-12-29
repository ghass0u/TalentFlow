import { Injectable, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import {
  APPLICATION_STATUS_LABELS,
  csvCell,
  EXPORT_SYNC_LIMIT,
  EXPORT_TTL_MINUTES,
  REJECTION_REASONS,
  WITHDRAWAL_REASONS,
  type ApplicationStatus,
  type CreateExportInput,
  type ExportDto,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { exportsTable, tenants } from '../db/schema';
import { FileStorage } from '../files/storage.service';
import { OutboxProcessor } from '../outbox/outbox.processor';
import { OutboxService } from '../outbox/outbox.service';
import { periodBounds } from './analytics.service';
import { NotificationsService } from './notifications.service';

/** Exports par membre et par heure (US-09.2 « limite de débit »). */
export const EXPORT_RATE_LIMIT = 10;
const REASONS: Record<string, string> = { ...REJECTION_REASONS, ...WITHDRAWAL_REASONS };

type ExportRow = typeof exportsTable.$inferSelect;

interface CsvRow extends Record<string, unknown> {
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  job_title: string;
  department: string | null;
  stage: string;
  status: ApplicationStatus;
  source: string | null;
  applied_at: Date;
  stage_entered_at: Date;
  closed_at: Date | null;
  outcome_reason: string | null;
}

/**
 * Export CSV des candidatures (US-09.2). Réservé aux rôles qui voient tout le
 * tenant ; les candidatures archivées (archive probatoire) n'y figurent jamais.
 * Le fichier n'est téléchargeable que par son demandeur, pendant une heure.
 */
@Injectable()
export class ExportsService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly processor: OutboxProcessor,
    private readonly storage: FileStorage,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.processor.register('export.generate', async (_tx, tenantId, message) => {
      if (message.type !== 'export.generate' || !tenantId) return;
      await this.generate(tenantId, message.payload.exportId);
    });
  }

  async create(auth: AuthContext, input: CreateExportInput, requestId: string | null): Promise<ExportDto> {
    const { id, sync } = await this.db.withTenant(auth.tenantId, async (tx) => {
      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(exportsTable)
        .where(and(eq(exportsTable.requestedBy, auth.userId), sql`${exportsTable.createdAt} > now() - interval '1 hour'`));
      if ((recent?.n ?? 0) >= EXPORT_RATE_LIMIT) {
        throw new AppError(429, 'RATE_LIMITED', 'Trop d’exports demandés en une heure. Réessayez plus tard.');
      }
      const { includeContact, ...filters } = input;
      const count = await this.count(tx, auth.tenantId, input);
      const id = newId();
      await tx.insert(exportsTable).values({ id, tenantId: auth.tenantId, requestedBy: auth.userId, filters, includeContact });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'export.generated',
        resourceType: 'export',
        resourceId: id,
        metadata: { filters, includeContact, rowCount: count, mode: count > EXPORT_SYNC_LIMIT ? 'async' : 'sync' },
        requestId,
      });
      if (count > EXPORT_SYNC_LIMIT) await this.outbox.enqueue(tx, auth.tenantId, { type: 'export.generate', payload: { exportId: id } });
      return { id, sync: count <= EXPORT_SYNC_LIMIT };
    });
    if (sync) await this.generate(auth.tenantId, id);
    return this.get(auth, id);
  }

  async list(auth: AuthContext): Promise<ExportDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(exportsTable)
        .where(eq(exportsTable.requestedBy, auth.userId))
        .orderBy(desc(exportsTable.createdAt))
        .limit(20);
      return rows.map(toDto);
    });
  }

  async get(auth: AuthContext, id: string): Promise<ExportDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => toDto(await this.own(tx, auth, id)));
  }

  /** Téléchargement : demandeur uniquement, lien non expiré, permission toujours détenue (garde). */
  async open(auth: AuthContext, id: string, requestId: string | null) {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const row = await this.own(tx, auth, id);
      if (row.status === 'expired' || (row.expiresAt && row.expiresAt < new Date())) {
        throw new AppError(410, 'EXPORT_EXPIRED', 'Ce lien a expiré. Relancez l’export.');
      }
      if (row.status !== 'ready' || !row.storageKey) throw new AppError(409, 'EXPORT_NOT_READY', 'L’export est encore en préparation.');
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'export.downloaded',
        resourceType: 'export',
        resourceId: id,
        metadata: { rowCount: row.rowCount },
        requestId,
      });
      return { stream: this.storage.read(row.storageKey), filename: `candidatures-${row.createdAt.toISOString().slice(0, 10)}.csv` };
    });
  }

  /** Génère le fichier ; appelé directement (synchrone) ou par l'outbox (volume important). */
  async generate(tenantId: string, exportId: string): Promise<void> {
    const result = await this.db.withTenant(tenantId, async (tx) => {
      const [row] = await tx.select().from(exportsTable).where(eq(exportsTable.id, exportId));
      if (!row || row.status !== 'pending') return null;
      const filters = row.filters as Omit<CreateExportInput, 'includeContact'>;
      const rows = await this.rows(tx, tenantId, { ...filters, includeContact: row.includeContact });
      const header = [
        'Candidat',
        ...(row.includeContact ? ['Email', 'Téléphone'] : []),
        'Offre',
        'Département',
        'Étape',
        'Statut',
        'Source',
        'Date de candidature',
        'Entrée dans l’étape',
        'Date de clôture',
        'Motif de clôture',
      ];
      const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
      const lines = rows.map((r) =>
        [
          `${r.first_name} ${r.last_name}`,
          ...(row.includeContact ? [r.email, r.phone] : []),
          r.job_title,
          r.department,
          r.stage,
          APPLICATION_STATUS_LABELS[r.status],
          r.source,
          day(r.applied_at),
          day(r.stage_entered_at),
          day(r.closed_at),
          r.outcome_reason ? (REASONS[r.outcome_reason] ?? r.outcome_reason) : '',
        ]
          .map(csvCell)
          .join(';'),
      );
      // BOM UTF-8 : ouverture correcte des accents dans Excel.
      const csv = `\uFEFF${[header.map(csvCell).join(';'), ...lines].join('\r\n')}\r\n`;
      const { key } = await this.storage.put(tenantId, Buffer.from(csv, 'utf8'));
      const expiresAt = new Date(Date.now() + EXPORT_TTL_MINUTES * 60_000);
      await tx
        .update(exportsTable)
        .set({ status: 'ready', storageKey: key, rowCount: rows.length, completedAt: new Date(), expiresAt })
        .where(eq(exportsTable.id, exportId));
      return { requestedBy: row.requestedBy, count: rows.length, async: rows.length > EXPORT_SYNC_LIMIT };
    });
    if (result?.async) {
      await this.db.withTenant(tenantId, (tx) =>
        this.notifications.create(tx, {
          tenantId,
          userId: result.requestedBy,
          type: 'export.ready',
          title: 'Votre export est prêt',
          body: `${result.count} candidature(s). Le lien reste valable ${EXPORT_TTL_MINUTES} minutes.`,
          link: '/app/analytics?exports=1',
          dedupeKey: `export:${exportId}`,
        }),
      );
    }
  }

  /** Supprime les fichiers expirés (appelé par le planificateur). */
  async purgeExpired(now = new Date()): Promise<number> {
    const tenantsRows = await this.db.system.select({ id: tenants.id }).from(tenants);
    let n = 0;
    for (const t of tenantsRows) {
      const expired = await this.db.withTenant(t.id, async (tx) => {
        const rows = await tx
          .update(exportsTable)
          .set({ status: 'expired' })
          .where(and(eq(exportsTable.status, 'ready'), lt(exportsTable.expiresAt, now)))
          .returning({ key: exportsTable.storageKey });
        return rows;
      });
      for (const r of expired) if (r.key) await this.storage.remove(r.key);
      n += expired.length;
    }
    return n;
  }

  private async own(tx: Tx, auth: AuthContext, id: string): Promise<ExportRow> {
    const [row] = await tx.select().from(exportsTable).where(and(eq(exportsTable.id, id), eq(exportsTable.requestedBy, auth.userId)));
    if (!row) throw Errors.notFound();
    return row;
  }

  private where(tenantId: string, tz: string, input: CreateExportInput) {
    const parts = [sql`a.tenant_id = ${tenantId}`, sql`a.archived_at IS NULL`, sql`c.merged_into_id IS NULL`];
    if (input.jobId) parts.push(sql`a.job_id = ${input.jobId}`);
    if (input.status) parts.push(sql`a.status = ${input.status}`);
    if (input.from || input.to) {
      const { start, end } = periodBounds(input.from ?? '2000-01-01', input.to ?? '2999-12-31', tz);
      parts.push(sql`a.applied_at >= ${start} AND a.applied_at < ${end}`);
    }
    return sql.join(parts, sql` AND `);
  }

  private async tz(tx: Tx, tenantId: string) {
    const [t] = await tx.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.timezone ?? 'Europe/Paris';
  }

  private async count(tx: Tx, tenantId: string, input: CreateExportInput): Promise<number> {
    const where = this.where(tenantId, await this.tz(tx, tenantId), input);
    const { rows } = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM applications a JOIN candidates c ON c.id = a.candidate_id WHERE ${where}`);
    return rows[0]?.n ?? 0;
  }

  private async rows(tx: Tx, tenantId: string, input: CreateExportInput): Promise<CsvRow[]> {
    const where = this.where(tenantId, await this.tz(tx, tenantId), input);
    const { rows } = await tx.execute<CsvRow>(sql`
      SELECT c.first_name, c.last_name, c.email, c.phone, j.title AS job_title, j.department, s.label AS stage,
             a.status, src.name AS source, a.applied_at, a.stage_entered_at, a.closed_at, a.outcome_reason
      FROM applications a
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = a.job_id
      JOIN job_stages s ON s.id = a.current_stage_id
      LEFT JOIN sources src ON src.id = a.source_id
      WHERE ${where}
      ORDER BY a.applied_at DESC, a.id`);
    return rows.map((r) => ({ ...r, applied_at: new Date(r.applied_at), stage_entered_at: new Date(r.stage_entered_at), closed_at: r.closed_at ? new Date(r.closed_at) : null }));
  }
}

function toDto(row: ExportRow): ExportDto {
  const expired = row.status === 'expired' || (row.status === 'ready' && row.expiresAt !== null && row.expiresAt < new Date());
  return {
    id: row.id,
    status: expired ? 'expired' : row.status,
    rowCount: row.rowCount,
    includeContact: row.includeContact,
    filters: row.filters,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    downloadUrl: row.status === 'ready' && !expired ? `/api/v1/exports/${row.id}/download` : null,
  };
}
