import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService, type Tx } from '../db/db.service';
import { MailerService } from './mailer.service';
import { REDACTED_FIELDS, type OutboxMessage } from './outbox.service';

const MAX_ATTEMPTS = 8;
const BATCH_SIZE = 20;
const POLL_INTERVAL_MS = 1000;

/** Gestionnaire enregistré par un module métier (automatisations, exports…). */
export type OutboxHandler = (tx: Tx, tenantId: string | null, message: OutboxMessage, eventId: string) => Promise<void>;

interface OutboxRow extends Record<string, unknown> {
  id: string;
  tenant_id: string | null;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
}

/**
 * Traite l'outbox par lots (FOR UPDATE SKIP LOCKED : plusieurs workers possibles).
 * Retry exponentiel avec jitter ; au-delà de MAX_ATTEMPTS, le message est mis de
 * côté (dead letter) avec sa dernière erreur (NFR-06).
 * Lot 0 : polling dans le processus API. Passage à BullMQ / worker dédié quand le
 * volume ou les types de jobs l'exigeront.
 */
@Injectable()
export class OutboxProcessor implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxProcessor.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Gestionnaires par préfixe de type (« event. », « automation. »…), appelés dans l'ordre d'inscription. */
  private readonly handlers: { prefix: string; fn: OutboxHandler }[] = [];

  register(prefix: string, fn: OutboxHandler) {
    this.handlers.push({ prefix, fn });
  }

  constructor(
    private readonly db: DbService,
    private readonly mailer: MailerService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (this.config.OUTBOX_POLLING === 'on') {
      this.timer = setInterval(() => void this.tick(), POLL_INTERVAL_MS);
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.processBatch();
    } catch (err) {
      this.logger.error('Échec du traitement de l’outbox', err instanceof Error ? err.stack : String(err));
    } finally {
      this.running = false;
    }
  }

  /** Retourne le nombre de messages traités avec succès. */
  async processBatch(): Promise<number> {
    return this.db.system.transaction(async (tx) => {
      const { rows } = await tx.execute<OutboxRow>(sql`
        SELECT id, tenant_id, type, payload, attempts FROM outbox_events
        WHERE processed_at IS NULL AND available_at <= now()
        ORDER BY available_at
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`);

      let ok = 0;
      for (const row of rows) {
        try {
          await this.handle(tx, row.tenant_id, { type: row.type, payload: row.payload } as OutboxMessage, row.id);
          const redacted = Object.fromEntries(
            Object.entries(row.payload).filter(([k]) => !(REDACTED_FIELDS as readonly string[]).includes(k)),
          );
          await tx.execute(sql`
            UPDATE outbox_events SET processed_at = now(), payload = ${JSON.stringify(redacted)}::jsonb, last_error = NULL
            WHERE id = ${row.id}`);
          ok++;
        } catch (err) {
          const attempts = row.attempts + 1;
          const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
          const dead = attempts >= MAX_ATTEMPTS;
          const delayMs = Math.min(2 ** attempts * 1000, 15 * 60_000) * (0.5 + Math.random() / 2);
          await tx.execute(sql`
            UPDATE outbox_events SET
              attempts = ${attempts},
              last_error = ${dead ? `DEAD: ${message}` : message},
              available_at = now() + ${`${Math.round(delayMs)} milliseconds`}::interval,
              processed_at = ${dead ? sql`now()` : sql`NULL`}
            WHERE id = ${row.id}`);
          if (dead && row.type === 'email.candidate_message') {
            // Le statut affiché reflète l'envoi réel : jamais « envoyé » après un échec définitif (US-08.1).
            await tx.execute(sql`
              UPDATE communications SET status = 'failed', error_code = 'PROVIDER_ERROR', updated_at = now()
              WHERE id = ${String(row.payload.communicationId)} AND tenant_id = ${row.tenant_id} AND status = 'queued'`);
          }
          this.logger.warn(`Outbox ${row.type} id=${row.id} tentative ${attempts} échouée${dead ? ' (abandon)' : ''}`);
        }
      }
      return ok;
    });
  }

  private async handle(tx: Tx, tenantId: string | null, message: OutboxMessage, eventId: string): Promise<void> {
    const registered = this.handlers.filter((h) => message.type.startsWith(h.prefix));
    if (registered.length) {
      for (const h of registered) await h.fn(tx, tenantId, message, eventId);
      return;
    }
    if (message.type === 'email.candidate_message') {
      await this.sendCandidateMessage(tx, tenantId, message.payload.communicationId);
      return;
    }
    if (message.type.startsWith('email.')) {
      await this.mailer.send(message);
      return;
    }
    if (message.type.startsWith('event.')) {
      // Événement sans consommateur inscrit : conservé, marqué traité.
      return;
    }
    throw new Error(`Type d'événement inconnu : ${message.type}`);
  }

  private async sendCandidateMessage(tx: Tx, tenantId: string | null, communicationId: string) {
    const { rows } = await tx.execute<{ recipient: string; subject: string; body: string; status: string; sender_email: string | null }>(sql`
      SELECT c.recipient, c.subject, c.body, c.status, u.email AS sender_email
      FROM communications c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.id = ${communicationId} AND c.tenant_id = ${tenantId}`);
    const comm = rows[0];
    if (!comm || comm.status !== 'queued') return;
    const providerId = await this.mailer.send({
      type: 'email.candidate_message.resolved',
      payload: { to: comm.recipient, subject: comm.subject, body: comm.body, communicationId, replyTo: comm.sender_email },
    });
    await tx.execute(sql`
      UPDATE communications SET status = 'sent', sent_at = now(), provider_id = ${providerId ?? null}, error_code = NULL, updated_at = now()
      WHERE id = ${communicationId} AND tenant_id = ${tenantId}`);
  }
}
