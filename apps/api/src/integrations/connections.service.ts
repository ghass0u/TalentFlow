import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import {
  PROVIDER_ERROR_MESSAGES,
  PROVIDER_INFO,
  type CalendarSettingsInput,
  type IntegrationConnectionDto,
  type IntegrationProvider,
  type SimulatedAuthorizeInput,
  type SimulatedFault,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService, type DbExecutor, type Tx } from '../db/db.service';
import { calendarSyncs, integrationConnections, oauthStates } from '../db/schema';
import { NotificationsService } from '../governance/notifications.service';
import { OutboxService } from '../outbox/outbox.service';
import { ProviderError, ProviderRegistry, type TokenSet } from './providers';
import { TokenCipher } from './token-cipher';

export type ConnectionRow = typeof integrationConnections.$inferSelect;
interface StoredTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
}

const STATE_TTL_MS = 10 * 60_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Résultat transmis à l'interface après le retour du fournisseur. */
export type CallbackResult = { provider: IntegrationProvider; result: 'connected' | 'denied' | 'error'; code?: string };

/**
 * Connexions aux fournisseurs (US-12.1, US-12.2) : OAuth avec état anti-CSRF et
 * PKCE, jetons chiffrés, rafraîchissement, révocation. Les appels externes ont
 * lieu hors transaction.
 */
@Injectable()
export class ConnectionsService {
  constructor(
    private readonly db: DbService,
    private readonly providers: ProviderRegistry,
    private readonly cipher: TokenCipher,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly notifications: NotificationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  redirectUri(provider: IntegrationProvider) {
    return `${this.config.WEB_ORIGIN}/api/v1/integrations/${provider}/callback`;
  }

  /** Démarre l'autorisation : état aléatoire à usage unique, lié à l'utilisateur et au fournisseur. */
  async connect(auth: AuthContext, provider: IntegrationProvider): Promise<{ authorizeUrl: string }> {
    if (provider === 'slack' && auth.role !== 'admin') throw Errors.forbidden();
    const state = randomBytes(24).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    await this.db.withTenant(auth.tenantId, async (tx) => {
      await tx.delete(oauthStates).where(and(eq(oauthStates.userId, auth.userId), sql`${oauthStates.expiresAt} < now()`));
      await tx.insert(oauthStates).values({
        id: newId(),
        tenantId: auth.tenantId,
        userId: auth.userId,
        provider,
        stateHash: sha(state),
        encryptedVerifier: this.cipher.encrypt(verifier),
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
      });
    });
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    return { authorizeUrl: this.providers.oauth(provider).authorizeUrl({ state, codeChallenge, redirectUri: this.redirectUri(provider) }) };
  }

  /** Retour du fournisseur. L'état doit exister, être récent, inutilisé, et appartenir à la session. */
  async callback(
    auth: AuthContext,
    provider: IntegrationProvider,
    query: { code?: string; state?: string; error?: string },
    requestId: string | null,
  ): Promise<CallbackResult> {
    if (!query.state) return { provider, result: 'error', code: 'INVALID_STATE' };
    const verifier = await this.db.withTenant(auth.tenantId, async (tx) => {
      const [row] = await tx.select().from(oauthStates).where(eq(oauthStates.stateHash, sha(query.state!))).for('update');
      if (!row || row.userId !== auth.userId || row.provider !== provider || row.usedAt || row.expiresAt < new Date()) return null;
      await tx.update(oauthStates).set({ usedAt: new Date() }).where(eq(oauthStates.id, row.id));
      return this.cipher.decrypt(row.encryptedVerifier);
    });
    if (!verifier) return { provider, result: 'error', code: 'INVALID_STATE' };
    if (query.error) return { provider, result: query.error === 'access_denied' ? 'denied' : 'error', code: query.error };
    if (!query.code) return { provider, result: 'error', code: 'MISSING_CODE' };

    let tokens: TokenSet;
    try {
      tokens = await this.providers.oauth(provider).exchangeCode({ code: query.code, codeVerifier: verifier, redirectUri: this.redirectUri(provider) });
    } catch (err) {
      return { provider, result: 'error', code: err instanceof ProviderError ? err.code : 'unknown' };
    }
    const expected = PROVIDER_INFO[provider].scopes.map((s) => s.scope.split(' ')).flat();
    const granted = tokens.scopes.join(' ').split(' ');
    if (!expected.every((s) => granted.includes(s))) {
      await this.providers.oauth(provider).revoke(tokens.accessToken);
      return { provider, result: 'error', code: 'SCOPES_MISSING' };
    }
    await this.providers.onAuthorize(provider, tokens.account);

    await this.db.withTenant(auth.tenantId, async (tx) => {
      const kind = PROVIDER_INFO[provider].kind;
      // Une seule connexion active par agenda d'utilisateur, ou par Slack de tenant : l'ancienne est remplacée.
      const previous = await tx
        .select()
        .from(integrationConnections)
        .where(
          and(
            eq(integrationConnections.kind, kind),
            ne(integrationConnections.status, 'revoked'),
            kind === 'calendar' ? eq(integrationConnections.userId, auth.userId) : isNull(integrationConnections.userId),
          ),
        );
      for (const p of previous) await this.markRevoked(tx, p, auth, requestId, 'replaced');
      const id = newId();
      const settings = kind === 'calendar' ? { syncEnabled: true, calendarId: 'primary' } : { channelId: null, channelName: null, events: [] };
      await tx.insert(integrationConnections).values({
        id,
        tenantId: auth.tenantId,
        userId: kind === 'calendar' ? auth.userId : null,
        provider,
        kind,
        status: 'active',
        account: tokens.account,
        scopes: granted,
        encryptedTokens: this.cipher.encryptJson({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt?.toISOString() ?? null }),
        tokenExpiresAt: tokens.expiresAt,
        settings,
        connectedBy: auth.userId,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'integration.connected',
        resourceType: 'integration_connection',
        resourceId: id,
        metadata: { provider, scopes: granted.length },
        requestId,
      });
      // Les entretiens à venir rejoignent l'agenda (et les synchronisations en échec reprennent).
      if (kind === 'calendar') await this.outbox.enqueue(tx, auth.tenantId, { type: 'calendar.backfill', payload: { userId: auth.userId } });
    });
    return { provider, result: 'connected' };
  }

  /** Déconnexion : révocation chez le fournisseur, jetons effacés, synchronisations arrêtées. */
  async disconnect(auth: AuthContext, id: string, requestId: string | null): Promise<void> {
    const row = await this.db.withTenant(auth.tenantId, (tx) => this.owned(tx, auth, id));
    if (row.encryptedTokens) {
      const tokens = this.cipher.decryptJson<StoredTokens>(row.encryptedTokens);
      try {
        await this.providers.oauth(row.provider).revoke(tokens.refreshToken ?? tokens.accessToken);
      } catch {
        // Le fournisseur peut déjà avoir révoqué l'accès : les jetons sont effacés de toute façon.
      }
    }
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const [current] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, id)).for('update');
      if (current && current.status !== 'revoked') await this.markRevoked(tx, current, auth, requestId, 'user');
    });
  }

  private async markRevoked(tx: Tx, row: ConnectionRow, auth: AuthContext, requestId: string | null, reason: 'user' | 'replaced') {
    const now = new Date();
    await tx
      .update(integrationConnections)
      .set({ status: 'revoked', encryptedTokens: null, tokenExpiresAt: null, disconnectedAt: now, updatedAt: now, version: row.version + 1 })
      .where(eq(integrationConnections.id, row.id));
    await tx
      .update(calendarSyncs)
      .set({ status: 'revoked', nextAttemptAt: null, updatedAt: now })
      .where(and(eq(calendarSyncs.connectionId, row.id), ne(calendarSyncs.status, 'removed')));
    await this.audit.record(tx, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      action: 'integration.disconnected',
      resourceType: 'integration_connection',
      resourceId: row.id,
      metadata: { provider: row.provider, reason },
      requestId,
    });
  }

  /** Connexion de l'utilisateur (agenda) ou du tenant (Slack, Admin). Hors scope : 404. */
  async owned(tx: DbExecutor, auth: AuthContext, id: string): Promise<ConnectionRow> {
    const [row] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, id));
    if (!row || row.status === 'revoked') throw Errors.notFound();
    if (row.kind === 'calendar' && row.userId !== auth.userId) throw Errors.notFound();
    if (row.kind === 'chat' && auth.role !== 'admin') throw Errors.notFound();
    return row;
  }

  async calendarConnection(tx: DbExecutor, userId: string): Promise<ConnectionRow | null> {
    const [row] = await tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.kind, 'calendar'), eq(integrationConnections.userId, userId), ne(integrationConnections.status, 'revoked')));
    return row ?? null;
  }

  async slackConnection(tx: DbExecutor): Promise<ConnectionRow | null> {
    const [row] = await tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.kind, 'chat'), isNull(integrationConnections.userId), ne(integrationConnections.status, 'revoked')));
    return row ?? null;
  }

  async updateCalendarSettings(auth: AuthContext, id: string, input: CalendarSettingsInput, requestId: string | null) {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const row = await this.owned(tx, auth, id);
      if (row.kind !== 'calendar') throw Errors.notFound();
      if (row.version !== input.expectedVersion) throw Errors.conflict({ version: row.version });
      const wasEnabled = (row.settings as { syncEnabled?: boolean }).syncEnabled !== false;
      await tx
        .update(integrationConnections)
        .set({ settings: { ...row.settings, syncEnabled: input.syncEnabled, calendarId: input.calendarId }, version: row.version + 1, updatedAt: new Date() })
        .where(eq(integrationConnections.id, id));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'integration.settings_updated',
        resourceType: 'integration_connection',
        resourceId: id,
        metadata: { provider: row.provider, syncEnabled: input.syncEnabled },
        requestId,
      });
      if (input.syncEnabled && !wasEnabled) await this.outbox.enqueue(tx, auth.tenantId, { type: 'calendar.backfill', payload: { userId: auth.userId } });
    });
  }

  /**
   * Appelle le fournisseur avec un jeton valide : rafraîchit s'il expire, retente
   * une fois après un jeton refusé. Une autorisation retirée passe la connexion
   * en « À reconnecter » et prévient l'utilisateur.
   */
  async withAccess<T>(tenantId: string, connectionId: string, fn: (token: string) => Promise<T>, opts: { probe?: boolean } = {}): Promise<T> {
    const load = () =>
      this.db.withTenant(tenantId, async (tx) => (await tx.select().from(integrationConnections).where(eq(integrationConnections.id, connectionId)))[0]);
    const row = await load();
    if (!row || row.status === 'revoked' || !row.encryptedTokens) throw new ProviderError('invalid_grant', false);
    if (row.status === 'expired') throw new ProviderError('invalid_grant', false);
    let tokens = this.cipher.decryptJson<StoredTokens>(row.encryptedTokens);
    const refresh = async () => {
      if (!tokens.refreshToken || row.provider === 'slack') throw new ProviderError(row.provider === 'slack' ? 'token_revoked' : 'invalid_grant', false);
      const fresh = await this.providers.calendars[row.provider].refresh(tokens.refreshToken);
      tokens = { accessToken: fresh.accessToken, refreshToken: fresh.refreshToken ?? tokens.refreshToken, expiresAt: fresh.expiresAt?.toISOString() ?? null };
      await this.db.withTenant(tenantId, (tx) =>
        tx
          .update(integrationConnections)
          .set({ encryptedTokens: this.cipher.encryptJson(tokens), tokenExpiresAt: fresh.expiresAt, updatedAt: new Date() })
          .where(eq(integrationConnections.id, connectionId)),
      );
    };
    try {
      if (tokens.expiresAt && new Date(tokens.expiresAt).getTime() < Date.now() + 60_000) await refresh();
      try {
        const result = await fn(tokens.accessToken);
        if (!opts.probe) await this.markHealthy(tenantId, row);
        return result;
      } catch (err) {
        if (!(err instanceof ProviderError) || err.code !== 'invalid_token') throw err;
        await refresh();
        const result = await fn(tokens.accessToken);
        if (!opts.probe) await this.markHealthy(tenantId, row);
        return result;
      }
    } catch (err) {
      if (err instanceof ProviderError) await this.recordProviderError(tenantId, row, err);
      throw err;
    }
  }

  private async markHealthy(tenantId: string, row: ConnectionRow) {
    await this.db.withTenant(tenantId, (tx) =>
      tx
        .update(integrationConnections)
        .set({ lastSyncAt: new Date(), ...(row.lastErrorCode ? { lastErrorCode: null, lastErrorAt: null } : {}), ...(row.status === 'error' ? { status: 'active' as const } : {}) })
        .where(eq(integrationConnections.id, row.id)),
    );
  }

  /** Erreur durable : la connexion change d'état et la personne concernée est prévenue. */
  async recordProviderError(tenantId: string, row: ConnectionRow, err: ProviderError) {
    const status = err.code === 'invalid_grant' || err.code === 'invalid_token' ? 'expired' : err.code === 'token_revoked' ? 'expired' : err.code === 'channel_not_found' ? 'error' : null;
    await this.db.withTenant(tenantId, async (tx) => {
      const [current] = await tx.select().from(integrationConnections).where(eq(integrationConnections.id, row.id)).for('update');
      if (!current || current.status === 'revoked') return;
      await tx
        .update(integrationConnections)
        .set({ lastErrorCode: err.code === 'invalid_token' ? 'invalid_grant' : err.code, lastErrorAt: new Date(), ...(status ? { status } : {}), updatedAt: new Date() })
        .where(eq(integrationConnections.id, row.id));
      if (status === 'expired' && current.status !== 'expired') {
        await this.audit.record(tx, {
          tenantId,
          actorId: null,
          action: 'integration.expired',
          resourceType: 'integration_connection',
          resourceId: row.id,
          metadata: { provider: row.provider, code: err.code },
          requestId: null,
        });
        const recipients = row.userId ? [row.userId] : await this.notifications.admins(tx, tenantId);
        for (const userId of recipients) {
          await this.notifications.create(tx, {
            tenantId,
            userId,
            type: 'integration.expired',
            title: `${PROVIDER_INFO[row.provider].label} : reconnectez le compte`,
            body: 'L’autorisation a expiré ou a été retirée. Les données restent dans TalentFlow ; la synchronisation reprendra après reconnexion.',
            link: '/app/settings/integrations',
            dedupeKey: `integration-expired-${row.id}`,
          });
        }
      }
    });
  }

  dto(row: ConnectionRow, fault: SimulatedFault): IntegrationConnectionDto {
    const info = PROVIDER_INFO[row.provider];
    return {
      id: row.id,
      provider: row.provider,
      status: row.status,
      account: row.account,
      scopes: info.scopes,
      connectedAt: row.createdAt.toISOString(),
      lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
      lastError: row.lastErrorCode
        ? { code: row.lastErrorCode, message: PROVIDER_ERROR_MESSAGES[row.lastErrorCode] ?? PROVIDER_ERROR_MESSAGES.unknown!, at: row.lastErrorAt!.toISOString() }
        : null,
      version: row.version,
      simulatedFault: fault,
    };
  }

  // ─── Fournisseur simulé ─────────────────────────────────────────────────────

  /** Écran d'autorisation simulé : renvoie l'URL de retour, comme le ferait le fournisseur. */
  async simulatedAuthorize(input: SimulatedAuthorizeInput): Promise<{ redirectUrl: string }> {
    // Seules les URL de retour « enregistrées » sont acceptées, comme chez un vrai fournisseur.
    if (input.redirectUri !== this.redirectUri(input.provider)) throw new AppError(400, 'INVALID_REDIRECT_URI', 'URL de retour non autorisée.');
    const url = new URL(input.redirectUri);
    url.searchParams.set('state', input.state);
    if (input.decision === 'deny') {
      url.searchParams.set('error', 'access_denied');
    } else {
      const code = await this.providers.world.issueCode(input.provider, input.account, {
        scopes: input.scope.split(' ').filter(Boolean),
        codeChallenge: input.codeChallenge,
        redirectUri: input.redirectUri,
      });
      url.searchParams.set('code', code);
    }
    return { redirectUrl: url.toString() };
  }

  async simulatedFault(row: ConnectionRow): Promise<SimulatedFault> {
    if (!row.account) return 'none';
    return (await this.providers.world.accountData(row.provider, row.account)).fault ?? 'none';
  }

  async setSimulatedFault(auth: AuthContext, id: string, fault: SimulatedFault) {
    const row = await this.db.withTenant(auth.tenantId, (tx) => this.owned(tx, auth, id));
    if (!row.account) throw Errors.notFound();
    await this.providers.world.setFault(row.provider, row.account, fault);
  }
}
