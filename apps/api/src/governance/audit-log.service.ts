import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, like, lt, or, type SQL } from 'drizzle-orm';
import { AUDIT_ACTION_LABELS, type AuditEventDto } from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { DbService } from '../db/db.service';
import { auditEvents, users } from '../db/schema';

export interface AuditQuery {
  action?: string;
  /** Famille d'actions (ex. « ai. » pour le journal du Copilot). */
  actionPrefix?: string;
  actorId?: string;
  resourceType?: string;
  resourceId?: string;
  from?: string;
  to?: string;
  cursor?: string;
}

/** Consultation du journal d'audit (lecture seule, Admin). Pagination par curseur (date|id). */
@Injectable()
export class AuditLogService {
  constructor(private readonly db: DbService) {}

  async list(auth: AuthContext, q: AuditQuery): Promise<{ items: AuditEventDto[]; nextCursor: string | null }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const where: (SQL | undefined)[] = [
        q.action ? eq(auditEvents.action, q.action) : undefined,
        q.actionPrefix ? like(auditEvents.action, `${q.actionPrefix.replace(/[%_\\]/g, '')}%`) : undefined,
        q.actorId ? eq(auditEvents.actorId, q.actorId) : undefined,
        q.resourceType ? eq(auditEvents.resourceType, q.resourceType) : undefined,
        q.resourceId ? eq(auditEvents.resourceId, q.resourceId) : undefined,
        q.from ? gte(auditEvents.createdAt, new Date(`${q.from}T00:00:00Z`)) : undefined,
        q.to ? lt(auditEvents.createdAt, new Date(Date.parse(`${q.to}T00:00:00Z`) + 86_400_000)) : undefined,
      ];
      if (q.cursor) {
        const [at, id] = q.cursor.split('|');
        const date = new Date(at!);
        if (!Number.isNaN(date.getTime()) && id) {
          where.push(or(lt(auditEvents.createdAt, date), and(eq(auditEvents.createdAt, date), lt(auditEvents.id, id))));
        }
      }
      const rows = await tx
        .select({ e: auditEvents, actorName: users.name })
        .from(auditEvents)
        .leftJoin(users, eq(users.id, auditEvents.actorId))
        .where(and(...where))
        .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
        .limit(51);
      const page = rows.slice(0, 50);
      const last = page.at(-1);
      return {
        items: page.map(({ e, actorName }) => ({
          id: e.id,
          action: e.action,
          label: AUDIT_ACTION_LABELS[e.action] ?? e.action,
          resourceType: e.resourceType,
          resourceId: e.resourceId,
          actor: e.actorId ? { id: e.actorId, name: actorName ?? '—' } : null,
          metadata: (e.metadata ?? {}) as Record<string, unknown>,
          createdAt: e.createdAt.toISOString(),
        })),
        nextCursor: rows.length > 50 && last ? `${last.e.createdAt.toISOString()}|${last.e.id}` : null,
      };
    });
  }
}
