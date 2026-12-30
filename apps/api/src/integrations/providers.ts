import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { PROVIDER_INFO, type CalendarProviderKey, type IntegrationProvider, type SimulatedFault } from '@talentflow/shared';
import { newId } from '../common/ids';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { simulatedProviderRecords } from '../db/schema';

// ─── Contrats internes (PRD §5.5) : indépendants du fournisseur ────────────────

/** Erreur normalisée : jamais de jeton ni de contenu dans le code ou le message. */
export class ProviderError extends Error {
  constructor(
    readonly code: 'rate_limited' | 'unavailable' | 'invalid_token' | 'invalid_grant' | 'not_found' | 'channel_not_found' | 'token_revoked' | 'bad_request',
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
  ) {
    super(code);
  }
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string[];
  account: string;
}

export interface CalendarEventInput {
  calendarId: string;
  /** Identifiant interne stable : rejouer l'appel ne crée jamais de doublon. */
  idempotencyKey: string;
  summary: string;
  description: string;
  start: Date;
  end: Date;
  timezone: string;
  location: string | null;
  url: string;
  sequence: number;
}

interface OAuthProvider {
  readonly key: IntegrationProvider;
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }): Promise<TokenSet>;
  revoke(token: string): Promise<void>;
}

export interface CalendarProvider extends OAuthProvider {
  readonly key: CalendarProviderKey;
  refresh(refreshToken: string): Promise<TokenSet>;
  listCalendars(accessToken: string): Promise<{ id: string; name: string }[]>;
  upsertEvent(accessToken: string, event: CalendarEventInput, externalId: string | null): Promise<{ externalId: string }>;
  deleteEvent(accessToken: string, calendarId: string, externalId: string): Promise<void>;
  freeBusy(accessToken: string, from: Date, to: Date): Promise<{ start: Date; end: Date }[]>;
}

export interface ChatProvider extends OAuthProvider {
  readonly key: 'slack';
  listChannels(token: string): Promise<{ id: string; name: string }[]>;
  postMessage(token: string, channelId: string, text: string): Promise<{ externalId: string }>;
}

export type CalendarProviders = Record<CalendarProviderKey, CalendarProvider>;

// ─── Fournisseurs simulés ──────────────────────────────────────────────────────

const ACCESS_TTL_MS = 3_600_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

interface AccountData extends Record<string, unknown> {
  fault?: SimulatedFault;
  faultRemaining?: number;
  calendars?: { id: string; name: string }[];
  channels?: { id: string; name: string }[];
  /** Plages occupées hors TalentFlow (rendez-vous personnels…). */
  busy?: { start: string; end: string }[];
}

const DEFAULT_CALENDARS = [
  { id: 'primary', name: 'Agenda principal' },
  { id: 'recrutement', name: 'Recrutement' },
];
const DEFAULT_CHANNELS = [
  { id: 'C-RECRUTEMENT', name: 'recrutement' },
  { id: 'C-GENERAL', name: 'general' },
  { id: 'C-TECH-HIRING', name: 'tech-hiring' },
];

/**
 * Ce qui vivrait chez Google, Microsoft ou Slack : comptes, codes, jetons,
 * événements et messages. Stocké hors tenant (`simulated_provider_records`).
 */
@Injectable()
export class SimulatedWorld {
  constructor(private readonly db: DbService) {}

  private get tx() {
    return this.db.system;
  }

  async record(provider: string, kind: 'code' | 'token' | 'event' | 'message' | 'account', key: string) {
    const [row] = await this.tx
      .select()
      .from(simulatedProviderRecords)
      .where(and(eq(simulatedProviderRecords.provider, provider), eq(simulatedProviderRecords.kind, kind), eq(simulatedProviderRecords.key, key)));
    return row ?? null;
  }

  async put(provider: string, kind: 'code' | 'token' | 'event' | 'message' | 'account', key: string, account: string, data: Record<string, unknown>) {
    const id = newId();
    const [row] = await this.tx
      .insert(simulatedProviderRecords)
      .values({ id, provider, kind, key, account, data })
      .onConflictDoUpdate({
        target: [simulatedProviderRecords.provider, simulatedProviderRecords.kind, simulatedProviderRecords.key],
        set: { data, account, updatedAt: new Date() },
      })
      .returning();
    return row!;
  }

  async remove(provider: string, kind: 'code' | 'token', key: string) {
    await this.tx
      .delete(simulatedProviderRecords)
      .where(and(eq(simulatedProviderRecords.provider, provider), eq(simulatedProviderRecords.kind, kind), eq(simulatedProviderRecords.key, key)));
  }

  async accountData(provider: string, account: string): Promise<AccountData> {
    return ((await this.record(provider, 'account', account))?.data ?? {}) as AccountData;
  }

  async ensureAccount(provider: string, account: string, defaults: AccountData) {
    if (!(await this.record(provider, 'account', account))) await this.put(provider, 'account', account, account, defaults);
  }

  async setFault(provider: string, account: string, fault: SimulatedFault) {
    const data = await this.accountData(provider, account);
    await this.put(provider, 'account', account, account, { ...data, fault, faultRemaining: fault === 'rate_limited' || fault === 'unavailable' ? 2 : undefined });
  }

  /** Panne simulée : les pannes transitoires s'épuisent après deux requêtes. */
  async checkFault(provider: string, account: string, operation: 'api' | 'refresh' | 'post') {
    const data = await this.accountData(provider, account);
    const fault = data.fault ?? 'none';
    if (fault === 'none') return;
    if (fault === 'rate_limited' || fault === 'unavailable') {
      const remaining = (data.faultRemaining ?? 0) - 1;
      await this.put(provider, 'account', account, account, { ...data, fault: remaining > 0 ? fault : 'none', faultRemaining: remaining > 0 ? remaining : undefined });
      throw new ProviderError(fault, true, fault === 'rate_limited' ? 1000 : undefined);
    }
    if (fault === 'invalid_grant') throw new ProviderError(operation === 'refresh' ? 'invalid_grant' : 'invalid_token', false);
    if (fault === 'token_revoked') throw new ProviderError('token_revoked', false);
    if (fault === 'channel_not_found' && operation === 'post') throw new ProviderError('channel_not_found', false);
  }

  async issueCode(provider: string, account: string, data: { scopes: string[]; codeChallenge: string; redirectUri: string }) {
    const code = `sim_${randomBytes(18).toString('base64url')}`;
    await this.put(provider, 'code', sha(code), account, { ...data, expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() });
    return code;
  }

  async issueTokens(provider: string, account: string, scopes: string[], withRefresh: boolean, grantId = newId()): Promise<TokenSet> {
    const accessToken = `simat_${randomBytes(24).toString('base64url')}`;
    const refreshToken = withRefresh ? `simrt_${randomBytes(24).toString('base64url')}` : null;
    const expiresAt = withRefresh ? new Date(Date.now() + ACCESS_TTL_MS) : null;
    await this.put(provider, 'token', sha(accessToken), account, { type: 'access', grantId, scopes, expiresAt: expiresAt?.toISOString() ?? null });
    if (refreshToken) await this.put(provider, 'token', sha(refreshToken), account, { type: 'refresh', grantId, scopes });
    return { accessToken, refreshToken, expiresAt, scopes, account };
  }

  async exchange(provider: string, input: { code: string; codeVerifier: string; redirectUri: string }, withRefresh: boolean): Promise<TokenSet> {
    const row = await this.record(provider, 'code', sha(input.code));
    if (!row) throw new ProviderError('invalid_grant', false);
    await this.remove(provider, 'code', sha(input.code));
    const data = row.data as { scopes: string[]; codeChallenge: string; redirectUri: string; expiresAt: string };
    if (new Date(data.expiresAt) < new Date() || data.redirectUri !== input.redirectUri || challengeOf(input.codeVerifier) !== data.codeChallenge) {
      throw new ProviderError('invalid_grant', false);
    }
    return this.issueTokens(provider, row.account, data.scopes, withRefresh);
  }

  /** Vérifie un jeton d'accès et renvoie le compte. */
  async authenticate(provider: string, token: string, operation: 'api' | 'post' = 'api'): Promise<string> {
    const row = await this.record(provider, 'token', sha(token));
    const data = row?.data as { type: string; expiresAt: string | null } | undefined;
    if (!row || data?.type !== 'access') throw new ProviderError(provider === 'slack' ? 'token_revoked' : 'invalid_token', false);
    if (data.expiresAt && new Date(data.expiresAt) < new Date()) throw new ProviderError('invalid_token', false);
    await this.checkFault(provider, row.account, operation);
    return row.account;
  }

  async refresh(provider: string, refreshToken: string): Promise<TokenSet> {
    const row = await this.record(provider, 'token', sha(refreshToken));
    const data = row?.data as { type: string; grantId: string; scopes: string[] } | undefined;
    if (!row || data?.type !== 'refresh') throw new ProviderError('invalid_grant', false);
    await this.checkFault(provider, row.account, 'refresh');
    const tokens = await this.issueTokens(provider, row.account, data.scopes, false, data.grantId);
    return { ...tokens, refreshToken, expiresAt: new Date(Date.now() + ACCESS_TTL_MS) };
  }

  /** Révocation : tous les jetons de la même autorisation. */
  async revoke(provider: string, token: string) {
    const row = await this.record(provider, 'token', sha(token));
    if (!row) return;
    const grantId = (row.data as { grantId: string }).grantId;
    await this.tx.execute(sql`
      DELETE FROM simulated_provider_records
      WHERE provider = ${provider} AND kind = 'token' AND data->>'grantId' = ${grantId}`);
  }

  async events(provider: string, account: string, from: Date, to: Date) {
    const rows = await this.tx
      .select()
      .from(simulatedProviderRecords)
      .where(and(eq(simulatedProviderRecords.provider, provider), eq(simulatedProviderRecords.account, account), eq(simulatedProviderRecords.kind, 'event')));
    return rows
      .map((r) => ({ id: r.id, ...(r.data as { start: string; end: string; status: string; summary: string; calendarId: string; sequence: number }) }))
      .filter((e) => e.status !== 'cancelled' && new Date(e.start) < to && new Date(e.end) > from);
  }

  async messages(provider: string, account: string, since: Date) {
    return this.tx
      .select()
      .from(simulatedProviderRecords)
      .where(and(eq(simulatedProviderRecords.provider, provider), eq(simulatedProviderRecords.account, account), eq(simulatedProviderRecords.kind, 'message'), gte(simulatedProviderRecords.createdAt, since)));
  }

  async eventById(provider: string, id: string) {
    const [row] = await this.tx.select().from(simulatedProviderRecords).where(and(eq(simulatedProviderRecords.provider, provider), eq(simulatedProviderRecords.id, id)));
    return row ?? null;
  }
}

abstract class SimulatedOAuth {
  constructor(
    protected readonly world: SimulatedWorld,
    protected readonly webOrigin: string,
  ) {}
  abstract readonly key: IntegrationProvider;

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    const params = new URLSearchParams({
      provider: this.key,
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      redirect_uri: input.redirectUri,
      scope: PROVIDER_INFO[this.key].scopes.map((s) => s.scope).join(' '),
    });
    return `${this.webOrigin}/simulated-provider/authorize?${params.toString()}`;
  }

  async revoke(token: string) {
    await this.world.revoke(this.key, token);
  }
}

export class SimulatedCalendarProvider extends SimulatedOAuth implements CalendarProvider {
  constructor(
    world: SimulatedWorld,
    webOrigin: string,
    readonly key: CalendarProviderKey,
  ) {
    super(world, webOrigin);
  }

  exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }) {
    return this.world.exchange(this.key, input, true);
  }

  refresh(refreshToken: string) {
    return this.world.refresh(this.key, refreshToken);
  }

  async listCalendars(accessToken: string) {
    const account = await this.world.authenticate(this.key, accessToken);
    return (await this.world.accountData(this.key, account)).calendars ?? DEFAULT_CALENDARS;
  }

  async upsertEvent(accessToken: string, event: CalendarEventInput, externalId: string | null) {
    const account = await this.world.authenticate(this.key, accessToken);
    // L'identifiant interne fait office de clé : un rejeu met à jour l'événement existant.
    const existing = await this.world.record(this.key, 'event', `${account}:${event.idempotencyKey}`);
    if (externalId && existing && existing.id !== externalId) throw new ProviderError('bad_request', false);
    const row = await this.world.put(this.key, 'event', `${account}:${event.idempotencyKey}`, account, {
      calendarId: event.calendarId,
      summary: event.summary,
      description: event.description,
      start: event.start.toISOString(),
      end: event.end.toISOString(),
      timezone: event.timezone,
      location: event.location,
      url: event.url,
      sequence: event.sequence,
      status: 'confirmed',
    });
    return { externalId: row.id };
  }

  async deleteEvent(accessToken: string, _calendarId: string, externalId: string) {
    const account = await this.world.authenticate(this.key, accessToken);
    const row = await this.world.eventById(this.key, externalId);
    if (!row || row.account !== account) return; // Déjà supprimé : succès idempotent.
    await this.world.put(this.key, 'event', row.key, account, { ...(row.data as object), status: 'cancelled' });
  }

  async freeBusy(accessToken: string, from: Date, to: Date) {
    const account = await this.world.authenticate(this.key, accessToken);
    const data = await this.world.accountData(this.key, account);
    const events = await this.world.events(this.key, account, from, to);
    const own = (data.busy ?? []).filter((b) => new Date(b.start) < to && new Date(b.end) > from);
    return [...events, ...own].map((b) => ({ start: new Date(b.start), end: new Date(b.end) })).sort((a, b) => a.start.getTime() - b.start.getTime());
  }
}

export class SimulatedSlackProvider extends SimulatedOAuth implements ChatProvider {
  readonly key = 'slack' as const;

  exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }) {
    // Jeton de bot Slack : pas d'expiration ni de jeton de rafraîchissement.
    return this.world.exchange(this.key, input, false);
  }

  async listChannels(token: string) {
    const account = await this.world.authenticate(this.key, token);
    return (await this.world.accountData(this.key, account)).channels ?? DEFAULT_CHANNELS;
  }

  async postMessage(token: string, channelId: string, text: string) {
    const account = await this.world.authenticate(this.key, token, 'post');
    const channels = (await this.world.accountData(this.key, account)).channels ?? DEFAULT_CHANNELS;
    if (!channels.some((c) => c.id === channelId)) throw new ProviderError('channel_not_found', false);
    const ts = `${Date.now() / 1000}`;
    const row = await this.world.put(this.key, 'message', `${account}:${ts}:${randomBytes(4).toString('hex')}`, account, { channelId, text });
    return { externalId: row.id };
  }
}

/** Fournisseurs simulés uniquement (décision du Lot 4) : brancher un vrai fournisseur ici. */
@Injectable()
export class ProviderRegistry {
  readonly calendars: CalendarProviders;
  readonly chat: ChatProvider;

  constructor(
    readonly world: SimulatedWorld,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.calendars = {
      google_calendar: new SimulatedCalendarProvider(world, config.WEB_ORIGIN, 'google_calendar'),
      microsoft_calendar: new SimulatedCalendarProvider(world, config.WEB_ORIGIN, 'microsoft_calendar'),
    };
    this.chat = new SimulatedSlackProvider(world, config.WEB_ORIGIN);
  }

  oauth(provider: IntegrationProvider): CalendarProvider | ChatProvider {
    return provider === 'slack' ? this.chat : this.calendars[provider];
  }

  /** Comptes par défaut créés à l'autorisation (agendas, canaux). */
  async onAuthorize(provider: IntegrationProvider, account: string) {
    await this.world.ensureAccount(provider, account, provider === 'slack' ? { channels: DEFAULT_CHANNELS } : { calendars: DEFAULT_CALENDARS });
  }
}
