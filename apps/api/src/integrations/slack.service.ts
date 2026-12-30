import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gt, lt, ne, sql } from 'drizzle-orm';
import {
  formatInZone,
  PROVIDER_ERROR_MESSAGES,
  SLACK_EVENTS,
  type SlackEvent,
  type SlackIntegrationDto,
  type SlackSettingsInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService, type DbExecutor } from '../db/db.service';
import { applications, integrationConnections, interviews, jobs, slackDeliveries } from '../db/schema';
import { OutboxProcessor } from '../outbox/outbox.processor';
import { OutboxService } from '../outbox/outbox.service';
import { ConnectionsService, type ConnectionRow } from './connections.service';
import { ProviderError, ProviderRegistry } from './providers';

const MAX_ATTEMPTS = 5;
/** Garde-fou : un message Slack ne contient jamais d'adresse email ni de téléphone (US-12.2). */
const PERSONAL_DATA = [/[\w.+-]+@[\w-]+\.[\w.-]+/, /(?:\+33|0)\s?[1-9](?:[\s.-]?\d{2}){4}/];

export function assertMinimal(text: string) {
  if (PERSONAL_DATA.some((re) => re.test(text))) throw new AppError(500, 'SLACK_MESSAGE_UNSAFE', 'Message Slack refusé : il contient une donnée personnelle.');
}

interface SlackSettings {
  channelId: string | null;
  channelName: string | null;
  events: SlackEvent[];
}

/**
 * Notifications Slack opérationnelles (US-12.2) : un canal choisi par l'Admin,
 * des messages minimaux (offre et lien), jamais de nom, d'email, de CV, de note
 * ni de motif de refus. Le lien ouvre TalentFlow, qui applique connexion et RBAC.
 */
@Injectable()
export class SlackService implements OnModuleInit {
  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly processor: OutboxProcessor,
    private readonly connections: ConnectionsService,
    private readonly providers: ProviderRegistry,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.processor.register('event.application_created', async (_tx, tenantId, message) => {
      if (!tenantId) return;
      const { applicationId } = message.payload as { applicationId: string };
      await this.notifyApplication(tenantId, applicationId);
    });
    this.processor.register('slack.deliver', async (_tx, tenantId, message) => {
      if (!tenantId) return;
      await this.deliver(tenantId, (message.payload as { deliveryId: string }).deliveryId);
    });
  }

  private settingsOf(row: ConnectionRow): SlackSettings {
    const s = row.settings as Partial<SlackSettings>;
    return { channelId: s.channelId ?? null, channelName: s.channelName ?? null, events: (s.events ?? []).filter((e) => (SLACK_EVENTS as readonly string[]).includes(e)) };
  }

  async overview(auth: AuthContext): Promise<SlackIntegrationDto> {
    const { conn, deliveries } = await this.db.withTenant(auth.tenantId, async (tx) => ({
      conn: await this.connections.slackConnection(tx),
      deliveries: await tx.select().from(slackDeliveries).orderBy(desc(slackDeliveries.createdAt)).limit(20),
    }));
    let channels: { id: string; name: string }[] = [];
    if (conn?.status === 'active' || conn?.status === 'error') {
      try {
        channels = await this.connections.withAccess(auth.tenantId, conn.id, (token) => this.providers.chat.listChannels(token), { probe: true });
      } catch {
        channels = [];
      }
    }
    const fresh = conn ? await this.db.withTenant(auth.tenantId, (tx) => this.connections.slackConnection(tx)) : null;
    return {
      connection: fresh ? { ...this.connections.dto(fresh, await this.connections.simulatedFault(fresh)), ...this.settingsOf(fresh) } : null,
      channels,
      deliveries: deliveries.map((d) => ({
        id: d.id,
        event: d.event as SlackEvent | 'test',
        status: d.status,
        text: d.text,
        errorCode: d.errorCode,
        errorMessage: d.errorCode ? (PROVIDER_ERROR_MESSAGES[d.errorCode] ?? PROVIDER_ERROR_MESSAGES.unknown!) : null,
        createdAt: d.createdAt.toISOString(),
        sentAt: d.sentAt?.toISOString() ?? null,
      })),
      simulated: true,
    };
  }

  async updateSettings(auth: AuthContext, input: SlackSettingsInput, requestId: string | null): Promise<SlackIntegrationDto> {
    const conn = await this.db.withTenant(auth.tenantId, (tx) => this.connections.slackConnection(tx));
    if (!conn) throw new AppError(409, 'SLACK_NOT_CONNECTED', 'Connectez d’abord Slack.');
    if (conn.version !== input.expectedVersion) throw Errors.conflict({ version: conn.version });
    let channelName: string | null = null;
    if (input.channelId) {
      const channels = await this.connections.withAccess(auth.tenantId, conn.id, (token) => this.providers.chat.listChannels(token), { probe: true }).catch((err: unknown) => {
        throw err instanceof ProviderError ? new AppError(502, 'PROVIDER_ERROR', PROVIDER_ERROR_MESSAGES[err.code] ?? PROVIDER_ERROR_MESSAGES.unknown!) : err;
      });
      const channel = channels.find((c) => c.id === input.channelId);
      if (!channel) throw new AppError(422, 'VALIDATION_ERROR', 'Canal introuvable.', { channelId: ['Ce canal n’existe pas ou n’est pas accessible.'] });
      channelName = channel.name;
    }
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const [current] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, conn.id)).for('update');
      if (!current || current.version !== input.expectedVersion) throw Errors.conflict({ version: current?.version });
      await tx
        .update(integrationConnections)
        .set({
          settings: { channelId: input.channelId, channelName, events: [...new Set(input.events)] },
          // Un nouveau canal valide lève l'erreur « canal introuvable ».
          ...(current.status === 'error' && input.channelId ? { status: 'active' as const, lastErrorCode: null, lastErrorAt: null } : {}),
          version: current.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(integrationConnections.id, conn.id));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'integration.settings_updated',
        resourceType: 'integration_connection',
        resourceId: conn.id,
        metadata: { provider: 'slack', events: input.events.length, channelSet: Boolean(input.channelId) },
        requestId,
      });
    });
    return this.overview(auth);
  }

  /** Notification de test, sans aucune donnée candidat, envoyée tout de suite. */
  async test(auth: AuthContext, requestId: string | null): Promise<SlackIntegrationDto> {
    const deliveryId = await this.db.withTenant(auth.tenantId, async (tx) => {
      const conn = await this.connections.slackConnection(tx);
      if (!conn) throw new AppError(409, 'SLACK_NOT_CONNECTED', 'Connectez d’abord Slack.');
      const { channelId } = this.settingsOf(conn);
      if (!channelId) throw new AppError(409, 'SLACK_CHANNEL_REQUIRED', 'Choisissez un canal avant d’envoyer un test.');
      const id = await this.createDelivery(tx, auth.tenantId, conn, 'test', `test:${newId()}`, 'Notification de test TalentFlow : la connexion à Slack fonctionne.', false);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'integration.test_sent',
        resourceType: 'integration_connection',
        resourceId: conn.id,
        metadata: { provider: 'slack' },
        requestId,
      });
      return id;
    });
    if (deliveryId) await this.deliver(auth.tenantId, deliveryId);
    return this.overview(auth);
  }

  private link(path: string) {
    return `${this.config.WEB_ORIGIN}${path}`;
  }

  /** Crée une livraison si l'événement est activé ; la clé de déduplication évite tout doublon. */
  async createDelivery(tx: DbExecutor, tenantId: string, conn: ConnectionRow, event: SlackEvent | 'test', dedupeKey: string, text: string, enqueue = true): Promise<string | null> {
    assertMinimal(text);
    const { channelId } = this.settingsOf(conn);
    if (!channelId) return null;
    const id = newId();
    const inserted = await tx
      .insert(slackDeliveries)
      .values({ id, tenantId, connectionId: conn.id, event, dedupeKey, channelId, text })
      .onConflictDoNothing()
      .returning({ id: slackDeliveries.id });
    if (!inserted.length) return null;
    if (enqueue) await this.outbox.enqueue(tx, tenantId, { type: 'slack.deliver', payload: { deliveryId: id } });
    return id;
  }

  private async activeFor(tx: DbExecutor, event: SlackEvent): Promise<ConnectionRow | null> {
    const conn = await this.connections.slackConnection(tx);
    if (!conn || conn.status !== 'active') return null;
    const s = this.settingsOf(conn);
    return s.channelId && s.events.includes(event) ? conn : null;
  }

  private async notifyApplication(tenantId: string, applicationId: string) {
    await this.db.withTenant(tenantId, async (t) => {
      const conn = await this.activeFor(t, 'application_received');
      if (!conn) return;
      const [row] = await t.select({ jobId: jobs.id, title: jobs.title }).from(applications).innerJoin(jobs, eq(jobs.id, applications.jobId)).where(eq(applications.id, applicationId));
      if (!row) return;
      await this.createDelivery(
        t,
        tenantId,
        conn,
        'application_received',
        `application_received:${applicationId}`,
        `Nouvelle candidature reçue pour l’offre « ${row.title} ». Ouvrir dans TalentFlow : ${this.link(`/app/jobs/${row.jobId}`)}`,
      );
    });
  }

  /** Passage planifié : entretiens du lendemain et évaluations en retard (une fois chacun). */
  async runScheduled(now = new Date()): Promise<number> {
    const tenants = await this.db.system
      .select({ tenantId: integrationConnections.tenantId })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.kind, 'chat'), eq(integrationConnections.status, 'active')));
    let created = 0;
    for (const { tenantId } of tenants) {
      created += await this.db.withTenant(tenantId, async (tx) => {
        let n = 0;
        const tomorrow = await this.activeFor(tx, 'interview_tomorrow');
        if (tomorrow) {
          const rows = await tx
            .select({ id: interviews.id, startAt: interviews.startAt, timezone: interviews.timezone, title: jobs.title })
            .from(interviews)
            .innerJoin(jobs, eq(jobs.id, interviews.jobId))
            .where(and(eq(interviews.status, 'scheduled'), gt(interviews.startAt, now), lt(interviews.startAt, new Date(now.getTime() + 24 * 3_600_000))));
          for (const r of rows) {
            const id = await this.createDelivery(
              tx,
              tenantId,
              tomorrow,
              'interview_tomorrow',
              `interview_tomorrow:${r.id}:${r.startAt.toISOString()}`,
              `Un entretien est prévu le ${formatInZone(r.startAt.toISOString(), r.timezone, { withZone: false })} pour l’offre « ${r.title} ». Détails dans TalentFlow : ${this.link(`/app/interviews/${r.id}`)}`,
            );
            if (id) n++;
          }
        }
        const overdue = await this.activeFor(tx, 'scorecard_overdue');
        if (overdue) {
          const rows = await tx.execute<{ id: string; title: string }>(sql`
            SELECT i.id, j.title FROM interviews i JOIN jobs j ON j.id = i.job_id
            WHERE i.status = 'scheduled' AND i.end_at < ${new Date(now.getTime() - 24 * 3_600_000)} AND i.end_at > ${new Date(now.getTime() - 7 * 24 * 3_600_000)}
              AND EXISTS (
                SELECT 1 FROM interview_participants ip
                LEFT JOIN scorecard_submissions s ON s.interview_id = ip.interview_id AND s.interviewer_id = ip.user_id
                WHERE ip.interview_id = "i"."id" AND (s.id IS NULL OR s.status <> 'submitted'))`);
          for (const r of rows.rows) {
            const id = await this.createDelivery(
              tx,
              tenantId,
              overdue,
              'scorecard_overdue',
              `scorecard_overdue:${r.id}`,
              `Une évaluation est attendue depuis plus de 24 h pour l’offre « ${r.title} ». Ouvrir l’entretien : ${this.link(`/app/interviews/${r.id}`)}`,
            );
            if (id) n++;
          }
        }
        return n;
      });
    }
    return created;
  }

  /** Envoi hors transaction ; erreurs normalisées et journalisées. */
  async deliver(tenantId: string, deliveryId: string): Promise<void> {
    const ctx = await this.db.withTenant(tenantId, async (tx) => {
      const [d] = await tx.select().from(slackDeliveries).where(eq(slackDeliveries.id, deliveryId));
      if (!d || d.status !== 'queued') return null;
      const [conn] = await tx.select().from(integrationConnections).where(and(eq(integrationConnections.id, d.connectionId), ne(integrationConnections.status, 'revoked')));
      return { d, conn: conn ?? null };
    });
    if (!ctx) return;
    const { d, conn } = ctx;
    const finish = (values: Partial<typeof slackDeliveries.$inferInsert>) =>
      this.db.withTenant(tenantId, (tx) => tx.update(slackDeliveries).set(values).where(eq(slackDeliveries.id, d.id)));
    if (!conn || conn.status === 'expired') {
      await finish({ status: 'failed', errorCode: conn?.lastErrorCode ?? 'token_revoked', attempts: d.attempts + 1 });
      return;
    }
    try {
      const { externalId } = await this.connections.withAccess(tenantId, conn.id, (token) => this.providers.chat.postMessage(token, d.channelId, d.text));
      await finish({ status: 'sent', externalId, sentAt: new Date(), errorCode: null, attempts: d.attempts + 1 });
    } catch (err) {
      const e = err instanceof ProviderError ? err : null;
      const attempts = d.attempts + 1;
      if (e?.retryable && attempts < MAX_ATTEMPTS) {
        const at = new Date(Date.now() + (e.retryAfterMs ?? 30_000 * 2 ** (attempts - 1)));
        await this.db.withTenant(tenantId, async (tx) => {
          await tx.update(slackDeliveries).set({ attempts, errorCode: e.code }).where(eq(slackDeliveries.id, d.id));
          await this.outbox.enqueue(tx, tenantId, { type: 'slack.deliver', payload: { deliveryId: d.id } }, { availableAt: at });
        });
        return;
      }
      await finish({ status: 'failed', errorCode: e ? (e.retryable ? 'max_attempts' : e.code === 'invalid_token' ? 'token_revoked' : e.code) : 'unknown', attempts });
    }
  }
}
