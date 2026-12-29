import { Injectable } from '@nestjs/common';
import { newId } from '../common/ids';
import type { DbExecutor } from '../db/db.service';
import { outboxEvents } from '../db/schema';

export type OutboxMessage =
  | { type: 'email.signup_confirmation'; payload: { to: string; name: string; token: string } }
  | { type: 'email.account_exists'; payload: { to: string } }
  | {
      type: 'email.invitation';
      payload: { to: string; organizationName: string; inviterName: string; role: string; token: string };
    };

/** Champs effacés du payload une fois le message traité (jetons, adresses). */
export const REDACTED_FIELDS = ['token', 'to'] as const;

/**
 * Outbox transactionnel (PRD §1.6, NFR-07) : l'événement est enregistré dans la
 * même transaction que la mutation, puis traité de façon asynchrone. Aucune
 * notification n'est perdue si le processus s'arrête entre les deux.
 */
@Injectable()
export class OutboxService {
  async enqueue(db: DbExecutor, tenantId: string | null, message: OutboxMessage): Promise<void> {
    await db.insert(outboxEvents).values({
      id: newId(),
      tenantId,
      type: message.type,
      payload: message.payload,
    });
  }
}
