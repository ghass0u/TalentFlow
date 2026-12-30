import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { emailWebhookSchema, type EmailWebhookInput } from '@talentflow/shared';
import { AppError } from '../common/errors';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { communications, webhookReceipts } from '../db/schema';

const TOLERANCE_MS = 5 * 60_000;
const DEV_SECRET = createHash('sha256').update('talentflow-dev-only-email-webhook').digest('hex');

/** Signature `t=<horodatage>,v1=<HMAC-SHA256(t.corps)>` (même schéma que les grands fournisseurs). */
export function signWebhook(secret: string, body: string, at = Date.now()): string {
  const t = Math.floor(at / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/** Ordre des statuts : un événement ne fait jamais revenir en arrière. */
const RANK: Record<string, number> = { queued: 0, failed: 1, sent: 2, delivered: 3, bounced: 4 };

/**
 * Webhooks de livraison des emails (PRD §5.5) : authentifiés par HMAC, refusés
 * hors fenêtre de 5 minutes (rejeu), dédupliqués par identifiant d'événement.
 */
@Injectable()
export class WebhooksService {
  readonly secret: string;

  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.secret = config.EMAIL_WEBHOOK_SECRET ?? DEV_SECRET;
  }

  verify(rawBody: Buffer | undefined, signature: string | undefined, now = Date.now()) {
    const invalid = () => new AppError(401, 'INVALID_SIGNATURE', 'Signature invalide.');
    if (!rawBody || !signature) throw invalid();
    const parts = Object.fromEntries(signature.split(',').map((p) => p.split('=', 2) as [string, string]));
    const t = Number(parts.t);
    if (!Number.isFinite(t) || !parts.v1 || Math.abs(now - t * 1000) > TOLERANCE_MS) throw invalid();
    const expected = createHmac('sha256', this.secret).update(`${t}.${rawBody.toString('utf8')}`).digest();
    const given = Buffer.from(parts.v1, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid();
  }

  async email(rawBody: Buffer | undefined, signature: string | undefined): Promise<{ status: 'processed' | 'duplicate' | 'ignored' }> {
    this.verify(rawBody, signature);
    const parsed = emailWebhookSchema.safeParse(JSON.parse(rawBody!.toString('utf8')));
    if (!parsed.success) throw new AppError(400, 'INVALID_PAYLOAD', 'Événement invalide.');
    const event: EmailWebhookInput = parsed.data;
    const inserted = await this.db.system
      .insert(webhookReceipts)
      .values({ id: `email:${event.id}`, source: 'email' })
      .onConflictDoNothing()
      .returning({ id: webhookReceipts.id });
    if (!inserted.length) return { status: 'duplicate' };
    // Aucun tenant connu à la réception : recherche système par identifiant fournisseur, puis mise à jour sous RLS.
    const [comm] = await this.db.system
      .select({ id: communications.id, tenantId: communications.tenantId, status: communications.status })
      .from(communications)
      .where(eq(communications.providerId, event.providerId));
    if (!comm || (RANK[event.type] ?? 0) <= (RANK[comm.status] ?? 0)) return { status: 'ignored' };
    await this.db.withTenant(comm.tenantId, (tx) =>
      tx
        .update(communications)
        .set({ status: event.type, errorCode: event.type === 'bounced' ? 'BOUNCED' : null, updatedAt: sql`now()` })
        .where(eq(communications.id, comm.id)),
    );
    return { status: 'processed' };
  }
}
