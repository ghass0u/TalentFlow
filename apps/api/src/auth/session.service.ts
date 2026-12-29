import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Role } from '@talentflow/shared';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { generateToken, hashToken } from '../common/crypto';
import { newId } from '../common/ids';
import { DbService, type DbExecutor } from '../db/db.service';
import { memberships, sessions, users } from '../db/schema';

export interface AuthContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  membershipId: string;
  role: Role;
}

export const SESSION_COOKIE = 'tf_session';
/** Mise à jour de last_seen_at au plus toutes les 5 minutes, pour limiter les écritures. */
const TOUCH_INTERVAL_MS = 5 * 60_000;

/**
 * Sessions opaques stockées en base (empreinte du jeton uniquement).
 * La validité est vérifiée à CHAQUE requête (session, compte et membership actifs),
 * donc une désactivation ou une révocation prend effet immédiatement, bien
 * en dessous des 5 minutes exigées par le PRD (§2.3).
 */
@Injectable()
export class SessionService {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get ttlMs() {
    return this.config.SESSION_TTL_HOURS * 3600_000;
  }

  async create(
    db: DbExecutor,
    params: { userId: string; tenantId: string; userAgent?: string },
  ): Promise<{ token: string; expiresAt: Date }> {
    const { token, hash } = generateToken();
    const expiresAt = new Date(Date.now() + this.ttlMs);
    await db.insert(sessions).values({
      id: newId(),
      userId: params.userId,
      tenantId: params.tenantId,
      tokenHash: hash,
      userAgent: params.userAgent?.slice(0, 300) ?? null,
      expiresAt,
    });
    return { token, expiresAt };
  }

  async resolve(token: string): Promise<AuthContext | null> {
    const now = new Date();
    const [row] = await this.db.system
      .select({
        sessionId: sessions.id,
        userId: sessions.userId,
        tenantId: sessions.tenantId,
        lastSeenAt: sessions.lastSeenAt,
        membershipId: memberships.id,
        role: memberships.role,
      })
      .from(sessions)
      .innerJoin(users, and(eq(users.id, sessions.userId), eq(users.status, 'active')))
      .innerJoin(
        memberships,
        and(
          eq(memberships.userId, sessions.userId),
          eq(memberships.tenantId, sessions.tenantId),
          eq(memberships.status, 'active'),
        ),
      )
      .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
      .limit(1);

    if (!row || !row.tenantId) return null;

    if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.db.system.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.sessionId));
    }

    return {
      sessionId: row.sessionId,
      userId: row.userId,
      tenantId: row.tenantId,
      membershipId: row.membershipId,
      role: row.role,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.system.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
  }

  /** Révoque toutes les sessions d'un utilisateur ouvertes sur un tenant donné. */
  async revokeForMembership(userId: string, tenantId: string): Promise<void> {
    await this.db.system
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(sessions.userId, userId), eq(sessions.tenantId, tenantId), isNull(sessions.revokedAt)));
  }

  async switchTenant(sessionId: string, tenantId: string): Promise<void> {
    await this.db.system.update(sessions).set({ tenantId }).where(eq(sessions.id, sessionId));
  }
}
