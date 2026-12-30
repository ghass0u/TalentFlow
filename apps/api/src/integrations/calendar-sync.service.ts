import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import {
  INTERVIEW_KIND_LABELS,
  PROVIDER_ERROR_MESSAGES,
  type BusyDto,
  type CalendarProviderKey,
  type InterviewCalendarSyncDto,
} from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { AppError } from '../common/errors';
import { newId } from '../common/ids';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { calendarSyncs, integrationConnections, interviewParticipants, interviews, jobs, memberships, users } from '../db/schema';
import { OutboxProcessor } from '../outbox/outbox.processor';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from '../recruiting/access';
import { ConnectionsService, type ConnectionRow } from './connections.service';
import { ProviderError, ProviderRegistry } from './providers';

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 30_000;
const BUSY_WINDOW_MAX_MS = 14 * 24 * 3_600_000;

type SyncRow = typeof calendarSyncs.$inferSelect;
type Op =
  | { type: 'upsert'; sync: SyncRow; connection: ConnectionRow; sequence: number }
  | { type: 'delete'; sync: SyncRow; connection: ConnectionRow };

/**
 * Synchronisation des entretiens avec les agendas (US-07.2, US-12.1). L'ATS reste
 * maître : une panne du fournisseur ne modifie jamais l'entretien. Chaque passage
 * réconcilie l'état voulu (participants dont l'agenda est connecté) avec l'état
 * connu, sans doublon grâce à une clé interne stable par entretien et personne.
 */
@Injectable()
export class CalendarSyncService implements OnModuleInit {
  private readonly logger = new Logger('CalendarSync');

  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly processor: OutboxProcessor,
    private readonly connections: ConnectionsService,
    private readonly providers: ProviderRegistry,
    private readonly access: RecruitingAccess,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    // Tout changement d'entretien déclenche une réconciliation, dans un message séparé.
    this.processor.register('event.interview_', async (tx, tenantId, message) => {
      if (!tenantId) return;
      const { interviewId } = message.payload as { interviewId: string };
      await this.outbox.enqueue(tx, tenantId, { type: 'calendar.sync', payload: { interviewId } });
    });
    this.processor.register('calendar.sync', async (_tx, tenantId, message) => {
      if (!tenantId) return;
      const { interviewId, userId } = message.payload as { interviewId: string; userId?: string };
      await this.sync(tenantId, interviewId, userId);
    });
    this.processor.register('calendar.backfill', async (_tx, tenantId, message) => {
      if (!tenantId) return;
      await this.backfill(tenantId, (message.payload as { userId: string }).userId);
    });
  }

  /** Réconcilie un entretien : création, mise à jour ou suppression des événements. */
  async sync(tenantId: string, interviewId: string, onlyUserId?: string): Promise<void> {
    const plan = await this.db.withTenant(tenantId, async (tx) => {
      const [interview] = await tx
        .select({ interview: interviews, jobTitle: jobs.title })
        .from(interviews)
        .innerJoin(jobs, eq(jobs.id, interviews.jobId))
        .where(eq(interviews.id, interviewId));
      if (!interview) return null;
      const participants =
        interview.interview.status === 'scheduled'
          ? (await tx.select({ userId: interviewParticipants.userId }).from(interviewParticipants).where(eq(interviewParticipants.interviewId, interviewId))).map((p) => p.userId)
          : [];
      const existing = await tx.select().from(calendarSyncs).where(eq(calendarSyncs.interviewId, interviewId)).for('update');
      const userIds = [...new Set([...participants, ...existing.map((e) => e.userId)])].filter((u) => !onlyUserId || u === onlyUserId);
      const conns = userIds.length
        ? await tx
            .select()
            .from(integrationConnections)
            .where(and(eq(integrationConnections.kind, 'calendar'), inArray(integrationConnections.userId, userIds), ne(integrationConnections.status, 'revoked')))
        : [];
      const connOf = (u: string) => conns.find((c) => c.userId === u) ?? null;
      const ops: Op[] = [];
      const now = new Date();

      for (const userId of userIds) {
        const conn = connOf(userId);
        let row = existing.find((e) => e.userId === userId) ?? null;
        const wanted = participants.includes(userId) && conn !== null && (conn.settings as { syncEnabled?: boolean }).syncEnabled !== false;
        if (wanted) {
          if (!row) {
            row = (
              await tx
                .insert(calendarSyncs)
                .values({ id: newId(), tenantId, interviewId, userId, connectionId: conn.id, provider: conn.provider, status: 'pending' })
                .returning()
            )[0]!;
          } else if (row.connectionId !== conn.id) {
            // Nouvelle connexion (autre compte possible) : l'ancien événement n'est plus joignable.
            row = (
              await tx
                .update(calendarSyncs)
                .set({ connectionId: conn.id, provider: conn.provider, externalEventId: null, syncedSequence: null, status: 'pending', attempts: 0, updatedAt: now })
                .where(eq(calendarSyncs.id, row.id))
                .returning()
            )[0]!;
          }
          if (conn.status !== 'active') {
            await tx
              .update(calendarSyncs)
              .set({ status: 'failed', lastErrorCode: conn.lastErrorCode ?? 'invalid_grant', lastErrorAt: now, nextAttemptAt: null, updatedAt: now })
              .where(eq(calendarSyncs.id, row!.id));
            continue;
          }
          if (row!.status !== 'synced' || row!.syncedSequence !== interview.interview.sequence) {
            ops.push({ type: 'upsert', sync: row!, connection: conn, sequence: interview.interview.sequence });
          }
        } else if (row && !['removed', 'revoked'].includes(row.status)) {
          if (row.externalEventId && conn && conn.id === row.connectionId && conn.status === 'active') {
            ops.push({ type: 'delete', sync: row, connection: conn });
          } else {
            await tx
              .update(calendarSyncs)
              .set({ status: conn ? 'removed' : 'revoked', nextAttemptAt: null, updatedAt: now })
              .where(eq(calendarSyncs.id, row.id));
          }
        }
      }
      return { interview: interview.interview, jobTitle: interview.jobTitle, ops };
    });
    if (!plan) return;

    for (const op of plan.ops) {
      try {
        if (op.type === 'upsert') {
          const calendarId = (op.connection.settings as { calendarId?: string }).calendarId ?? 'primary';
          const i = plan.interview;
          const provider = this.providers.calendars[op.connection.provider as CalendarProviderKey];
          const { externalId } = await this.connections.withAccess(tenantId, op.connection.id, (token) =>
            provider.upsertEvent(
              token,
              {
                calendarId,
                idempotencyKey: `talentflow-${i.id}-${op.sync.userId}`,
                // Minimisation : ni nom du candidat ni contenu du dossier dans l'agenda.
                summary: `${INTERVIEW_KIND_LABELS[i.kind]} · ${plan.jobTitle}`,
                description: `Entretien planifié dans TalentFlow. Participants, consignes et documents : ${this.link(i.id)}`,
                start: i.startAt,
                end: i.endAt,
                timezone: i.timezone,
                location: i.meetingUrl ?? i.location,
                url: this.link(i.id),
                sequence: i.sequence,
              },
              op.sync.externalEventId,
            ),
          );
          await this.record(tenantId, op.sync.id, { status: 'synced', externalEventId: externalId, syncedSequence: op.sequence, calendarId, syncedAt: new Date() });
        } else {
          const provider = this.providers.calendars[op.connection.provider as CalendarProviderKey];
          await this.connections.withAccess(tenantId, op.connection.id, (token) =>
            provider.deleteEvent(token, op.sync.calendarId ?? 'primary', op.sync.externalEventId!),
          );
          await this.record(tenantId, op.sync.id, { status: 'removed', syncedAt: new Date() });
        }
      } catch (err) {
        await this.failed(tenantId, interviewId, op.sync, err);
      }
    }
  }

  private async record(tenantId: string, syncId: string, values: Partial<SyncRow>) {
    await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(calendarSyncs)
        .set({ ...values, attempts: 0, nextAttemptAt: null, lastErrorCode: null, lastErrorAt: null, updatedAt: new Date() })
        .where(eq(calendarSyncs.id, syncId)),
    );
  }

  /** Erreur transitoire : nouvelle tentative avec backoff. Erreur durable : « À resynchroniser ». */
  private async failed(tenantId: string, interviewId: string, sync: SyncRow, err: unknown) {
    const providerError = err instanceof ProviderError ? err : null;
    if (!providerError) this.logger.warn(`Synchronisation ${sync.id} : erreur inattendue (${err instanceof Error ? err.name : 'inconnue'})`);
    const attempts = sync.attempts + 1;
    const retry = providerError?.retryable && attempts < MAX_ATTEMPTS;
    const code = !providerError ? 'unknown' : providerError.code === 'invalid_token' ? 'invalid_grant' : retry || !providerError.retryable ? providerError.code : 'max_attempts';
    const delay = providerError?.retryAfterMs ?? BASE_DELAY_MS * 2 ** (attempts - 1);
    const nextAttemptAt = retry ? new Date(Date.now() + delay) : null;
    await this.db.withTenant(tenantId, async (tx) => {
      await tx
        .update(calendarSyncs)
        .set({ status: retry ? 'retrying' : 'failed', attempts, lastErrorCode: code, lastErrorAt: new Date(), nextAttemptAt, updatedAt: new Date() })
        .where(eq(calendarSyncs.id, sync.id));
      if (retry) {
        await this.outbox.enqueue(tx, tenantId, { type: 'calendar.sync', payload: { interviewId, userId: sync.userId } }, { availableAt: nextAttemptAt! });
      }
    });
  }

  private link(interviewId: string) {
    return `${this.config.WEB_ORIGIN}/app/interviews/${interviewId}`;
  }

  /** Après connexion ou réactivation : les entretiens à venir de la personne rejoignent son agenda. */
  async backfill(tenantId: string, userId: string) {
    const rows = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ id: interviews.id })
        .from(interviews)
        .innerJoin(interviewParticipants, eq(interviewParticipants.interviewId, interviews.id))
        .where(and(eq(interviewParticipants.userId, userId), eq(interviews.status, 'scheduled'), gt(interviews.endAt, new Date())))
        .orderBy(asc(interviews.startAt)),
    );
    for (const r of rows) await this.sync(tenantId, r.id, userId);
  }

  /** Relance manuelle par la personne concernée (après reconnexion, par exemple). */
  async resync(auth: AuthContext, interviewId: string): Promise<InterviewCalendarSyncDto[]> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getInterview(tx, auth, interviewId);
      const conn = await this.connections.calendarConnection(tx, auth.userId);
      if (!conn) throw new AppError(409, 'CALENDAR_NOT_CONNECTED', 'Connectez votre agenda depuis Paramètres → Intégrations.');
      if (conn.status !== 'active') throw new AppError(409, 'CALENDAR_RECONNECT_REQUIRED', PROVIDER_ERROR_MESSAGES.invalid_grant!);
      await tx
        .update(calendarSyncs)
        .set({ status: 'pending', attempts: 0, nextAttemptAt: null, updatedAt: new Date() })
        .where(and(eq(calendarSyncs.interviewId, interviewId), eq(calendarSyncs.userId, auth.userId)));
    });
    await this.sync(auth.tenantId, interviewId, auth.userId);
    return this.statuses(auth, interviewId);
  }

  async statuses(auth: AuthContext, interviewId: string): Promise<InterviewCalendarSyncDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getInterview(tx, auth, interviewId);
      const people = await tx
        .select({ userId: users.id, name: users.name })
        .from(interviewParticipants)
        .innerJoin(users, eq(users.id, interviewParticipants.userId))
        .where(eq(interviewParticipants.interviewId, interviewId))
        .orderBy(asc(users.name));
      const syncs = await tx.select().from(calendarSyncs).where(eq(calendarSyncs.interviewId, interviewId));
      const conns = people.length
        ? await tx
            .select()
            .from(integrationConnections)
            .where(and(eq(integrationConnections.kind, 'calendar'), inArray(integrationConnections.userId, people.map((p) => p.userId)), ne(integrationConnections.status, 'revoked')))
        : [];
      return people.map((p) => {
        const s = syncs.find((x) => x.userId === p.userId);
        const conn = conns.find((c) => c.userId === p.userId);
        const status = !conn ? null : s?.status ?? 'pending';
        return {
          userId: p.userId,
          name: p.name,
          provider: (conn?.provider as CalendarProviderKey | undefined) ?? null,
          status,
          error: s?.lastErrorCode && s.lastErrorAt ? { code: s.lastErrorCode, message: PROVIDER_ERROR_MESSAGES[s.lastErrorCode] ?? PROVIDER_ERROR_MESSAGES.unknown!, at: s.lastErrorAt.toISOString() } : null,
          syncedAt: s?.syncedAt?.toISOString() ?? null,
          canResync: p.userId === auth.userId && conn?.status === 'active' && status !== 'synced',
        };
      });
    });
  }

  /**
   * Disponibilités (US-12.1) : plages occupées des agendas connectés, sans titre.
   * Les entretiens TalentFlow sont exclus : les conflits internes sont déjà signalés.
   */
  async busy(auth: AuthContext, userIds: string[], from: Date, to: Date): Promise<BusyDto[]> {
    if (!(to > from) || to.getTime() - from.getTime() > BUSY_WINDOW_MAX_MS) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Période invalide (14 jours au plus).', { to: ['Période invalide (14 jours au plus).'] });
    }
    const ids = [...new Set(userIds)].slice(0, 20);
    const setup = await this.db.withTenant(auth.tenantId, async (tx) => {
      const people = ids.length
        ? await tx
            .select({ userId: users.id, name: users.name })
            .from(memberships)
            .innerJoin(users, eq(users.id, memberships.userId))
            .where(and(eq(memberships.tenantId, auth.tenantId), eq(memberships.status, 'active'), inArray(memberships.userId, ids)))
        : [];
      const conns = people.length
        ? await tx
            .select()
            .from(integrationConnections)
            .where(and(eq(integrationConnections.kind, 'calendar'), inArray(integrationConnections.userId, people.map((p) => p.userId)), ne(integrationConnections.status, 'revoked')))
        : [];
      const internal = people.length
        ? await tx
            .select({ userId: interviewParticipants.userId, startAt: interviews.startAt, endAt: interviews.endAt })
            .from(interviewParticipants)
            .innerJoin(interviews, eq(interviews.id, interviewParticipants.interviewId))
            .where(and(inArray(interviewParticipants.userId, people.map((p) => p.userId)), eq(interviews.status, 'scheduled'), lt(interviews.startAt, to), gt(interviews.endAt, from)))
        : [];
      return { people, conns, internal };
    });
    const result: BusyDto[] = [];
    for (const p of setup.people) {
      const conn = setup.conns.find((c) => c.userId === p.userId);
      if (!conn || conn.status !== 'active') {
        result.push({ userId: p.userId, name: p.name, connected: false, busy: [], error: conn ? PROVIDER_ERROR_MESSAGES.invalid_grant! : null });
        continue;
      }
      try {
        const blocks = await this.connections.withAccess(auth.tenantId, conn.id, (token) =>
          this.providers.calendars[conn.provider as CalendarProviderKey].freeBusy(token, from, to),
        );
        const own = setup.internal.filter((x) => x.userId === p.userId);
        const external = blocks.filter((b) => !own.some((o) => o.startAt.getTime() === b.start.getTime() && o.endAt.getTime() === b.end.getTime()));
        result.push({ userId: p.userId, name: p.name, connected: true, busy: external.map((b) => ({ start: b.start.toISOString(), end: b.end.toISOString() })), error: null });
      } catch (err) {
        const code = err instanceof ProviderError ? (err.code === 'invalid_token' ? 'invalid_grant' : err.code) : 'unknown';
        result.push({ userId: p.userId, name: p.name, connected: true, busy: [], error: PROVIDER_ERROR_MESSAGES[code] ?? PROVIDER_ERROR_MESSAGES.unknown! });
      }
    }
    return result;
  }

  /** Filet de sécurité planifié : relance les synchronisations restées en attente. */
  async reconcile(now = new Date()): Promise<number> {
    const stale = new Date(now.getTime() - 5 * 60_000);
    const rows = await this.db.system
      .select({ tenantId: calendarSyncs.tenantId, interviewId: calendarSyncs.interviewId, userId: calendarSyncs.userId })
      .from(calendarSyncs)
      .where(
        or(
          and(eq(calendarSyncs.status, 'pending'), lt(calendarSyncs.updatedAt, stale)),
          and(eq(calendarSyncs.status, 'retrying'), lt(calendarSyncs.nextAttemptAt, stale)),
          and(eq(calendarSyncs.status, 'retrying'), isNull(calendarSyncs.nextAttemptAt)),
        ),
      )
      .limit(100);
    for (const r of rows) {
      await this.outbox.enqueue(this.db.system, r.tenantId, { type: 'calendar.sync', payload: { interviewId: r.interviewId, userId: r.userId } });
    }
    return rows.length;
  }

  /** Nombre de synchronisations en attente ou en échec d'un utilisateur. */
  async counts(tenantId: string, userId: string) {
    const [row] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({
          pending: sql<number>`count(*) FILTER (WHERE ${calendarSyncs.status} IN ('pending', 'retrying'))::int`,
          failed: sql<number>`count(*) FILTER (WHERE ${calendarSyncs.status} = 'failed')::int`,
        })
        .from(calendarSyncs)
        .where(eq(calendarSyncs.userId, userId)),
    );
    return { pending: row?.pending ?? 0, failed: row?.failed ?? 0 };
  }
}
