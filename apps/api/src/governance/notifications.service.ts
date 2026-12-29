import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { NotificationDto } from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type DbExecutor } from '../db/db.service';
import { memberships, notifications, users } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';

export interface NewNotification {
  tenantId: string;
  userId: string;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  /** Une seule notification par clé et par destinataire (anti-spam). */
  dedupeKey?: string | null;
  /** Doubler par un email (rappels non silencieux). */
  email?: boolean;
}

/**
 * Notifications dans l'application. Le contenu reste minimal : un titre, un lien
 * vers la ressource, jamais de CV, de note ni de motif de refus.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
  ) {}

  /** Retourne true si la notification a été créée (false si doublon ou membre inactif). */
  async create(tx: DbExecutor, n: NewNotification): Promise<boolean> {
    const [member] = await tx
      .select({ email: users.email, name: users.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, n.tenantId), eq(memberships.userId, n.userId), eq(memberships.status, 'active')));
    if (!member) return false;
    const inserted = await tx
      .insert(notifications)
      .values({
        id: newId(),
        tenantId: n.tenantId,
        userId: n.userId,
        type: n.type,
        title: n.title,
        body: n.body ?? null,
        link: n.link ?? null,
        dedupeKey: n.dedupeKey ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    if (!inserted.length) return false;
    if (n.email) {
      await this.outbox.enqueue(tx, n.tenantId, {
        type: 'email.notification',
        payload: { to: member.email, name: member.name, title: n.title, body: n.body ?? null, link: n.link ?? null },
      });
    }
    return true;
  }

  async list(auth: AuthContext, opts: { unreadOnly: boolean; before?: string }): Promise<{ items: NotificationDto[]; unread: number }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, auth.userId),
            opts.unreadOnly ? isNull(notifications.readAt) : undefined,
            opts.before ? lt(notifications.createdAt, new Date(opts.before)) : undefined,
          ),
        )
        .orderBy(desc(notifications.createdAt))
        .limit(50);
      const [count] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(eq(notifications.userId, auth.userId), isNull(notifications.readAt)));
      return { items: rows.map(toDto), unread: count?.n ?? 0 };
    });
  }

  async markRead(auth: AuthContext, id: string): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const updated = await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.id, id), eq(notifications.userId, auth.userId)))
        .returning({ id: notifications.id });
      if (!updated.length) throw Errors.notFound();
    });
  }

  async markAllRead(auth: AuthContext): Promise<void> {
    await this.db.withTenant(auth.tenantId, (tx) =>
      tx.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.userId, auth.userId), isNull(notifications.readAt))),
    );
  }

  /** Destinataires « Privacy Admin » : les Admins actifs du tenant. */
  async admins(tx: DbExecutor, tenantId: string): Promise<string[]> {
    const rows = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'admin'), eq(memberships.status, 'active')));
    return rows.map((r) => r.userId);
  }
}

function toDto(n: typeof notifications.$inferSelect): NotificationDto {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    link: n.link,
    createdAt: n.createdAt.toISOString(),
    readAt: n.readAt?.toISOString() ?? null,
  };
}
