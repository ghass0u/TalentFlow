import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { MailerService } from './mailer.service';
import { REDACTED_FIELDS, type OutboxMessage } from './outbox.service';

const MAX_ATTEMPTS = 8;
const BATCH_SIZE = 20;
const POLL_INTERVAL_MS = 1000;

interface OutboxRow extends Record<string, unknown> {
  id: string;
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
        SELECT id, type, payload, attempts FROM outbox_events
        WHERE processed_at IS NULL AND available_at <= now()
        ORDER BY available_at
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`);

      let ok = 0;
      for (const row of rows) {
        try {
          await this.handle({ type: row.type, payload: row.payload } as OutboxMessage);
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
          this.logger.warn(`Outbox ${row.type} id=${row.id} tentative ${attempts} échouée${dead ? ' (abandon)' : ''}`);
        }
      }
      return ok;
    });
  }

  private async handle(message: OutboxMessage): Promise<void> {
    if (message.type.startsWith('email.')) {
      await this.mailer.send(message);
      return;
    }
    if (message.type.startsWith('event.')) {
      // Aucun consommateur avant le moteur d'automatisations (Lot 3) : l'événement est conservé, marqué traité.
      return;
    }
    throw new Error(`Type d'événement inconnu : ${message.type}`);
  }
}
