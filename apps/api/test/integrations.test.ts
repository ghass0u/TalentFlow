import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signWebhook, WebhooksService } from '../src/integrations/webhooks.service';
import { SlackService } from '../src/integrations/slack.service';
import { CalendarSyncService } from '../src/integrations/calendar-sync.service';
import {
  addMember,
  auditActions,
  createCandidate,
  createPublishedJob,
  createTestContext,
  createWorkspace,
  interviewInput,
  type Agent,
  type TestContext,
  type Workspace,
} from './helpers';

let ctx: TestContext;
let ws: Workspace;
let other: Workspace;
let recruiter: Awaited<ReturnType<typeof addMember>>;
let hm: Awaited<ReturnType<typeof addMember>>;
let interviewer: Awaited<ReturnType<typeof addMember>>;
let interviewer2: Awaited<ReturnType<typeof addMember>>;

const WEB = 'http://localhost:3000';
const email = () => `${Math.random().toString(36).slice(2)}@candidat.test`;

beforeAll(async () => {
  ctx = await createTestContext();
  ws = await createWorkspace(ctx);
  other = await createWorkspace(ctx);
  recruiter = await addMember(ctx, ws, 'recruiter');
  hm = await addMember(ctx, ws, 'hiring_manager');
  interviewer = await addMember(ctx, ws, 'interviewer');
  interviewer2 = await addMember(ctx, ws, 'interviewer');
});
afterAll(async () => {
  await ctx.close();
});

/** Lance OAuth, passe l'écran simulé du fournisseur, puis suit le retour. */
async function authorize(agent: Agent, provider: string, account: string, decision: 'approve' | 'deny' = 'approve') {
  const { authorizeUrl } = (await agent.post(`/v1/integrations/${provider}/connect`).expect(200)).body as { authorizeUrl: string };
  const url = new URL(authorizeUrl);
  const p = Object.fromEntries(url.searchParams);
  const { redirectUrl } = (
    await agent
      .post('/v1/simulated-provider/authorize', {
        provider,
        state: p.state,
        redirectUri: p.redirect_uri,
        scope: p.scope,
        codeChallenge: p.code_challenge,
        decision,
        account,
      })
      .expect(200)
  ).body as { redirectUrl: string };
  return { url, redirectUrl, callbackPath: redirectUrl.replace(`${WEB}/api`, '') };
}

async function connect(agent: Agent, provider: string, account: string) {
  const { callbackPath } = await authorize(agent, provider, account);
  const res = await agent.get(callbackPath).expect(302);
  expect(res.headers.location).toContain('result=connected');
  await ctx.flushOutbox();
  return res;
}

async function calendarOf(agent: Agent) {
  return (await agent.get('/v1/integrations/calendar').expect(200)).body;
}

/** Événements de l'agenda simulé d'un compte (le « monde extérieur »). */
async function externalEvents(provider: string, account: string) {
  const { rows } = await ctx.owner.query<{ id: string; data: { status: string; summary: string; start: string; sequence: number; description: string } }>(
    "SELECT id, data FROM simulated_provider_records WHERE provider = $1 AND account = $2 AND kind = 'event' ORDER BY created_at",
    [provider, account],
  );
  return rows;
}

async function setFault(agent: Agent, connectionId: string, fault: string) {
  await agent.post(`/v1/integrations/${connectionId}/simulated-fault`, { fault }).expect(204);
}

/** Les nouvelles tentatives sont différées : on les rend disponibles tout de suite. */
async function flushRetries() {
  await ctx.owner.query('UPDATE outbox_events SET available_at = now() WHERE processed_at IS NULL');
  await ctx.flushOutbox();
}

async function planInterview(participantIds: string[], overrides: Record<string, unknown> = {}) {
  const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
  const c = await createCandidate(ws, { jobId: job.id, email: email() });
  const interview = (await recruiter.agent.post(`/v1/applications/${c.applications[0]!.id}/interviews`, interviewInput(participantIds, overrides)).expect(201)).body;
  await ctx.flushOutbox();
  return { job, interview, applicationId: c.applications[0]!.id };
}

describe('US-12.1 — Connexion d’un agenda (OAuth simulé)', () => {
  it('redirige vers le fournisseur avec des droits minimaux documentés et un état anti-CSRF', async () => {
    const { authorizeUrl } = (await recruiter.agent.post('/v1/integrations/google_calendar/connect').expect(200)).body;
    const url = new URL(authorizeUrl);
    expect(url.pathname).toBe('/simulated-provider/authorize');
    expect(url.searchParams.get('scope')).toBe(
      'openid email https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/calendar.freebusy',
    );
    expect(url.searchParams.get('scope')).not.toContain('auth/calendar ');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')!.length).toBeGreaterThanOrEqual(32);
    expect(url.searchParams.get('redirect_uri')).toBe(`${WEB}/api/v1/integrations/google_calendar/callback`);
  });

  it('connecte le compte, chiffre les jetons et revient avec un statut explicite', async () => {
    await connect(recruiter.agent, 'google_calendar', 'karim@agenda.test');
    const cal = await calendarOf(recruiter.agent);
    expect(cal.connection).toMatchObject({ provider: 'google_calendar', status: 'active', account: 'karim@agenda.test', syncEnabled: true, calendarId: 'primary' });
    expect(cal.connection.scopes.map((s: { purpose: string }) => s.purpose).every(Boolean)).toBe(true);
    expect(cal.calendars.length).toBeGreaterThan(0);
    const { rows } = await ctx.owner.query<{ encrypted_tokens: string }>('SELECT encrypted_tokens FROM integration_connections WHERE id = $1', [cal.connection.id]);
    expect(rows[0]!.encrypted_tokens).toMatch(/^v1\./);
    expect(rows[0]!.encrypted_tokens).not.toMatch(/simat_|simrt_/);
    expect(JSON.stringify(cal)).not.toMatch(/simat_|simrt_|encrypted/);
    expect(await auditActions(ctx, ws.tenantId)).toContain('integration.connected');
  });

  it('refuse un état inconnu, réutilisé, ou lancé par une autre personne', async () => {
    const { callbackPath } = await authorize(interviewer.agent, 'microsoft_calendar', 'thomas@agenda.test');
    // Rejoué par quelqu'un d'autre (lien transmis) : refusé.
    const stolen = await interviewer2.agent.get(callbackPath).expect(302);
    expect(stolen.headers.location).toContain('result=error');
    expect(stolen.headers.location).toContain('code=INVALID_STATE');
    // Le propriétaire de l'état réussit, une seule fois.
    expect((await interviewer.agent.get(callbackPath).expect(302)).headers.location).toContain('result=connected');
    expect((await interviewer.agent.get(callbackPath).expect(302)).headers.location).toContain('code=INVALID_STATE');
    const forged = await interviewer.agent.get('/v1/integrations/microsoft_calendar/callback?code=sim_x&state=etat-invente-par-un-attaquant').expect(302);
    expect(forged.headers.location).toContain('code=INVALID_STATE');
    await ctx.flushOutbox();
  });

  it('gère le refus d’autorisation et un état expiré', async () => {
    const { callbackPath } = await authorize(hm.agent, 'google_calendar', 'manager@agenda.test', 'deny');
    expect((await hm.agent.get(callbackPath).expect(302)).headers.location).toContain('result=denied');
    const second = await authorize(hm.agent, 'google_calendar', 'manager@agenda.test');
    await ctx.owner.query("UPDATE oauth_states SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [hm.userId]);
    expect((await hm.agent.get(second.callbackPath).expect(302)).headers.location).toContain('code=INVALID_STATE');
    expect((await calendarOf(hm.agent)).connection).toBeNull();
  });

  it('refuse une URL de retour non enregistrée sur l’écran du fournisseur', async () => {
    const { authorizeUrl } = (await hm.agent.post('/v1/integrations/google_calendar/connect').expect(200)).body;
    const p = Object.fromEntries(new URL(authorizeUrl).searchParams);
    await hm.agent
      .post('/v1/simulated-provider/authorize', { provider: 'google_calendar', state: p.state, redirectUri: 'https://pirate.example/callback', scope: p.scope, codeChallenge: p.code_challenge, decision: 'approve', account: 'x@y.test' })
      .expect(400);
  });

  it('un utilisateur ne voit et ne gère que sa propre connexion ; inter-tenant 404', async () => {
    const mine = (await calendarOf(recruiter.agent)).connection;
    await interviewer2.agent.delete(`/v1/integrations/${mine.id}`).expect(404);
    await interviewer2.agent.put(`/v1/integrations/calendar/${mine.id}/settings`, { expectedVersion: mine.version, syncEnabled: false, calendarId: 'primary' }).expect(404);
    await other.agent.delete(`/v1/integrations/${mine.id}`).expect(404);
    await other.agent.post(`/v1/integrations/${mine.id}/simulated-fault`, { fault: 'unavailable' }).expect(404);
    await ctx.agent().get('/v1/integrations/calendar').expect(401);
    await recruiter.agent.post('/v1/integrations/inconnu/connect').expect(404);
  });
});

describe('US-07.2 — Synchronisation des entretiens', () => {
  it('crée un événement par participant connecté, sans le nom du candidat, et sans .ics pour lui', async () => {
    const before = ctx.mailer.sent.length;
    const { interview } = await planInterview([recruiter.userId, interviewer2.userId]);
    const events = await externalEvents('google_calendar', 'karim@agenda.test');
    const mine = events.filter((e) => e.data.description.includes(interview.id));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.data.status).toBe('confirmed');
    expect(mine[0]!.data.summary).toBe('Visio · Développeur·se backend');
    const statuses = (await recruiter.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(200)).body;
    expect(statuses.find((s: { userId: string }) => s.userId === recruiter.userId)).toMatchObject({ status: 'synced', provider: 'google_calendar' });
    // Sans agenda connecté : invitation .ics comme avant.
    expect(statuses.find((s: { userId: string }) => s.userId === interviewer2.userId)).toMatchObject({ status: null, provider: null });
    const invites = ctx.mailer.sent.slice(before).filter((m) => m.type === 'email.interview');
    const toRecruiter = invites.find((m) => 'to' in m.payload && m.payload.to === recruiter.email)!;
    const toOther = invites.find((m) => 'to' in m.payload && m.payload.to === interviewer2.email)!;
    expect(ctx.mailer.render(toRecruiter)!.icalEvent).toBeUndefined();
    expect(ctx.mailer.render(toRecruiter)!.text).toContain('agenda Google Agenda');
    expect(ctx.mailer.render(toOther)!.icalEvent).toBeDefined();
  });

  it('met à jour sans doublon, retire l’événement d’un participant retiré, puis annule', async () => {
    const { interview } = await planInterview([recruiter.userId, interviewer.userId]);
    const owned = (rows: Awaited<ReturnType<typeof externalEvents>>) => rows.filter((e) => e.data.description.includes(interview.id));
    expect(owned(await externalEvents('microsoft_calendar', 'thomas@agenda.test'))).toHaveLength(1);

    const moved = (
      await recruiter.agent.patch(`/v1/interviews/${interview.id}`, { ...interviewInput([recruiter.userId]), time: '16:00', version: interview.version }).expect(200)
    ).body;
    await ctx.flushOutbox();
    const karim = owned(await externalEvents('google_calendar', 'karim@agenda.test'));
    expect(karim).toHaveLength(1);
    expect(karim[0]!.data.sequence).toBe(moved.sequence ?? karim[0]!.data.sequence);
    expect(new Date(karim[0]!.data.start).toISOString()).toBe(moved.startAt);
    const thomas = owned(await externalEvents('microsoft_calendar', 'thomas@agenda.test'));
    expect(thomas[0]!.data.status).toBe('cancelled');

    // Rejouer la synchronisation ne crée rien de plus (idempotence).
    await ctx.app.get(CalendarSyncService).sync(ws.tenantId, interview.id);
    await ctx.owner.query("UPDATE calendar_syncs SET status = 'pending' WHERE interview_id = $1", [interview.id]);
    await ctx.app.get(CalendarSyncService).sync(ws.tenantId, interview.id);
    expect(owned(await externalEvents('google_calendar', 'karim@agenda.test'))).toHaveLength(1);

    await recruiter.agent.post(`/v1/interviews/${interview.id}/cancel`, { reason: 'Poste suspendu', version: moved.version }).expect(200);
    await ctx.flushOutbox();
    expect(owned(await externalEvents('google_calendar', 'karim@agenda.test'))[0]!.data.status).toBe('cancelled');
    const statuses = (await recruiter.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(200)).body;
    expect(statuses.map((s: { status: string }) => s.status)).toEqual(['removed']);
    const { rows } = await ctx.owner.query<{ status: string }>('SELECT status FROM calendar_syncs WHERE interview_id = $1', [interview.id]);
    expect(rows.map((r) => r.status).sort()).toEqual(['removed', 'removed']);
  });

  it('panne transitoire : nouvelle tentative avec backoff, puis synchronisé', async () => {
    const conn = (await calendarOf(recruiter.agent)).connection;
    await setFault(recruiter.agent, conn.id, 'unavailable');
    const { interview } = await planInterview([recruiter.userId]);
    const first = (await recruiter.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(200)).body[0];
    expect(first).toMatchObject({ status: 'retrying', error: { code: 'unavailable' } });
    // L'entretien reste intact dans l'ATS.
    expect((await recruiter.agent.get(`/v1/interviews/${interview.id}`).expect(200)).body.status).toBe('scheduled');
    await flushRetries();
    await flushRetries();
    const done = (await recruiter.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(200)).body[0];
    expect(done).toMatchObject({ status: 'synced', error: null });
  });

  it('autorisation retirée : « À resynchroniser », reconnexion, puis reprise sans perte', async () => {
    const conn = (await calendarOf(interviewer.agent)).connection;
    await setFault(interviewer.agent, conn.id, 'invalid_grant');
    // Jeton d'accès expiré : le rafraîchissement échoue chez le fournisseur.
    await ctx.owner.query("UPDATE integration_connections SET token_expires_at = now() WHERE id = $1", [conn.id]);
    const { interview } = await planInterview([interviewer.userId]);
    const status = (await interviewer.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(200)).body[0];
    expect(status).toMatchObject({ status: 'failed', error: { code: 'invalid_grant' }, canResync: false });
    const cal = await calendarOf(interviewer.agent);
    expect(cal.connection.status).toBe('expired');
    expect(cal.failed).toBeGreaterThan(0);
    expect(await auditActions(ctx, ws.tenantId)).toContain('integration.expired');
    const notif = (await interviewer.agent.get('/v1/notifications').expect(200)).body.items;
    expect(notif.some((n: { type: string }) => n.type === 'integration.expired')).toBe(true);
    await interviewer.agent.post(`/v1/interviews/${interview.id}/calendar-sync/resync`).expect(409);

    // Reconnexion : la synchronisation reprend pour les entretiens à venir.
    await setFault(interviewer.agent, conn.id, 'none');
    await connect(interviewer.agent, 'microsoft_calendar', 'thomas.nouveau@agenda.test');
    const after = (await interviewer.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(200)).body[0];
    expect(after.status).toBe('synced');
    expect((await externalEvents('microsoft_calendar', 'thomas.nouveau@agenda.test')).some((e) => e.data.description.includes(interview.id))).toBe(true);
  });

  it('resynchronisation manuelle de son propre événement', async () => {
    const { interview } = await planInterview([recruiter.userId]);
    await ctx.owner.query("UPDATE calendar_syncs SET status = 'failed', last_error_code = 'unavailable', last_error_at = now() WHERE interview_id = $1", [interview.id]);
    const res = (await recruiter.agent.post(`/v1/interviews/${interview.id}/calendar-sync/resync`).expect(200)).body;
    expect(res[0]).toMatchObject({ status: 'synced' });
    await other.agent.post(`/v1/interviews/${interview.id}/calendar-sync/resync`).expect(404);
    await other.agent.get(`/v1/interviews/${interview.id}/calendar-sync`).expect(404);
  });

  it('désactiver la synchronisation ou déconnecter arrête les synchronisations futures', async () => {
    const conn = (await calendarOf(recruiter.agent)).connection;
    await recruiter.agent.put(`/v1/integrations/calendar/${conn.id}/settings`, { expectedVersion: conn.version, syncEnabled: false, calendarId: 'recrutement' }).expect(200);
    await recruiter.agent.put(`/v1/integrations/calendar/${conn.id}/settings`, { expectedVersion: conn.version, syncEnabled: true, calendarId: 'primary' }).expect(409);
    const { interview } = await planInterview([recruiter.userId]);
    expect((await externalEvents('google_calendar', 'karim@agenda.test')).some((e) => e.data.description.includes(interview.id))).toBe(false);

    await recruiter.agent.delete(`/v1/integrations/${conn.id}`).expect(204);
    const { rows } = await ctx.owner.query<{ encrypted_tokens: string | null; status: string }>('SELECT encrypted_tokens, status FROM integration_connections WHERE id = $1', [conn.id]);
    expect(rows[0]).toEqual({ encrypted_tokens: null, status: 'revoked' });
    const tokens = await ctx.owner.query("SELECT 1 FROM simulated_provider_records WHERE provider = 'google_calendar' AND account = 'karim@agenda.test' AND kind = 'token'");
    expect(tokens.rowCount).toBe(0);
    const { rows: syncs } = await ctx.owner.query<{ status: string }>(
      "SELECT DISTINCT status FROM calendar_syncs WHERE connection_id = $1 AND status <> 'removed'",
      [conn.id],
    );
    expect(syncs.map((s) => s.status)).toEqual(['revoked']);
    expect((await calendarOf(recruiter.agent)).connection).toBeNull();
    expect(await auditActions(ctx, ws.tenantId)).toContain('integration.disconnected');
    // Sans connexion : de nouveau une invitation .ics.
    const before = ctx.mailer.sent.length;
    await planInterview([recruiter.userId]);
    const invite = ctx.mailer.sent.slice(before).find((m) => m.type === 'email.interview' && 'to' in m.payload && m.payload.to === recruiter.email)!;
    expect(ctx.mailer.render(invite)!.icalEvent).toBeDefined();
  });

  it('expose les plages occupées sans détail, hors entretiens TalentFlow', async () => {
    await connect(hm.agent, 'google_calendar', 'manager@agenda.test');
    const start = new Date(Date.now() + 2 * 86_400_000);
    await ctx.owner.query(
      "UPDATE simulated_provider_records SET data = data || $1::jsonb WHERE provider = 'google_calendar' AND kind = 'account' AND key = 'manager@agenda.test'",
      [JSON.stringify({ busy: [{ start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() }] })],
    );
    const q = `userIds=${hm.userId},${interviewer2.userId}&from=${new Date().toISOString()}&to=${new Date(Date.now() + 7 * 86_400_000).toISOString()}`;
    const res = (await recruiter.agent.get(`/v1/calendar/busy?${q}`).expect(200)).body;
    const manager = res.find((r: { userId: string }) => r.userId === hm.userId);
    expect(manager.connected).toBe(true);
    expect(manager.busy).toEqual([{ start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() }]);
    expect(Object.keys(manager.busy[0])).toEqual(['start', 'end']);
    expect(res.find((r: { userId: string }) => r.userId === interviewer2.userId)).toMatchObject({ connected: false, busy: [] });
    await interviewer.agent.get(`/v1/calendar/busy?${q}`).expect(403);
    await hm.agent.get(`/v1/calendar/busy?${q}`).expect(403);
    const tooLong = `userIds=${hm.userId}&from=${new Date().toISOString()}&to=${new Date(Date.now() + 30 * 86_400_000).toISOString()}`;
    await recruiter.agent.get(`/v1/calendar/busy?${tooLong}`).expect(422);
    // Un membre d'un autre tenant n'est jamais interrogé.
    const cross = (await other.agent.get(`/v1/calendar/busy?userIds=${hm.userId}&from=${new Date().toISOString()}&to=${new Date(Date.now() + 86_400_000).toISOString()}`).expect(200)).body;
    expect(cross).toEqual([]);
  });

  it('la tâche de réconciliation relance les synchronisations restées en attente', async () => {
    const { interview } = await planInterview([hm.userId]);
    await ctx.owner.query("UPDATE calendar_syncs SET status = 'pending', updated_at = now() - interval '10 minutes' WHERE interview_id = $1", [interview.id]);
    expect(await ctx.app.get(CalendarSyncService).reconcile()).toBeGreaterThan(0);
    await ctx.flushOutbox();
    const { rows } = await ctx.owner.query<{ status: string }>('SELECT status FROM calendar_syncs WHERE interview_id = $1', [interview.id]);
    expect(rows[0]!.status).toBe('synced');
  });
});

describe('US-12.2 — Notifications Slack non sensibles', () => {
  let slackConn: { id: string; version: number };

  it('seul l’Admin connecte et règle Slack', async () => {
    await recruiter.agent.post('/v1/integrations/slack/connect').expect(403);
    await recruiter.agent.get('/v1/integrations/slack').expect(403);
    await hm.agent.post('/v1/integrations/slack/test').expect(403);
    await connect(ws.agent, 'slack', 'Espace Slack de test');
    const s = (await ws.agent.get('/v1/integrations/slack').expect(200)).body;
    expect(s.connection).toMatchObject({ provider: 'slack', status: 'active', channelId: null, events: [] });
    expect(s.connection.scopes.map((x: { scope: string }) => x.scope)).toEqual(['chat:write', 'channels:read']);
    expect(s.channels.map((c: { name: string }) => c.name)).toContain('recrutement');
    slackConn = s.connection;
    await other.agent.delete(`/v1/integrations/${slackConn.id}`).expect(404);
  });

  it('exige un canal valide, puis envoie un test sans donnée candidat', async () => {
    await ws.agent.post('/v1/integrations/slack/test').expect(409);
    await ws.agent.put('/v1/integrations/slack/settings', { expectedVersion: slackConn.version, channelId: 'C-INEXISTANT', events: [] }).expect(422);
    const s = (
      await ws.agent
        .put('/v1/integrations/slack/settings', { expectedVersion: slackConn.version, channelId: 'C-RECRUTEMENT', events: ['application_received', 'interview_tomorrow', 'scorecard_overdue'] })
        .expect(200)
    ).body;
    expect(s.connection).toMatchObject({ channelId: 'C-RECRUTEMENT', channelName: 'recrutement' });
    const t = (await ws.agent.post('/v1/integrations/slack/test').expect(200)).body;
    expect(t.deliveries[0]).toMatchObject({ event: 'test', status: 'sent' });
    expect(t.deliveries[0].text).toBe('Notification de test TalentFlow : la connexion à Slack fonctionne.');
    expect(await auditActions(ctx, ws.tenantId)).toContain('integration.test_sent');
    slackConn = t.connection;
  });

  it('nouvelle candidature et entretien du lendemain : message minimal avec lien soumis à l’authentification', async () => {
    const job = await createPublishedJob(ws);
    const c = await createCandidate(ws, { jobId: job.id, email: email(), firstName: 'Zoé', lastName: 'Secretnom' });
    await ctx.flushOutbox();
    const tomorrow = new Date(Date.now() + 20 * 3_600_000);
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(tomorrow);
    const time = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }).format(tomorrow);
    const interview = (await recruiter.agent.post(`/v1/applications/${c.applications[0]!.id}/interviews`, interviewInput([interviewer2.userId], { date, time })).expect(201)).body;
    await ctx.flushOutbox();
    expect(await ctx.app.get(SlackService).runScheduled()).toBeGreaterThan(0);
    // Idempotent : un second passage ne renvoie rien.
    expect(await ctx.app.get(SlackService).runScheduled()).toBe(0);
    await ctx.flushOutbox();
    const { deliveries } = (await ws.agent.get('/v1/integrations/slack').expect(200)).body as { deliveries: { event: string; text: string; status: string }[] };
    const received = deliveries.find((d) => d.event === 'application_received' && d.text.includes(job.id))!;
    const soon = deliveries.find((d) => d.event === 'interview_tomorrow' && d.text.includes(interview.id))!;
    for (const d of [received, soon]) {
      expect(d.status).toBe('sent');
      expect(d.text).not.toMatch(/Zoé|Secretnom|@|candidat\.test/);
    }
    // Lien profond : sans session, connexion exigée ; sans droit, rien n'est révélé.
    await ctx.agent().get(`/v1/interviews/${interview.id}`).expect(401);
    await interviewer.agent.get(`/v1/interviews/${interview.id}`).expect(404);
    await other.agent.get(`/v1/interviews/${interview.id}`).expect(404);
  });

  it('canal supprimé puis application désinstallée : états explicites, journalisés', async () => {
    await setFault(ws.agent, slackConn.id, 'channel_not_found');
    let s = (await ws.agent.post('/v1/integrations/slack/test').expect(200)).body;
    expect(s.deliveries[0]).toMatchObject({ status: 'failed', errorCode: 'channel_not_found' });
    expect(s.connection.status).toBe('error');
    await setFault(ws.agent, slackConn.id, 'none');
    s = (await ws.agent.put('/v1/integrations/slack/settings', { expectedVersion: s.connection.version, channelId: 'C-TECH-HIRING', events: ['application_received'] }).expect(200)).body;
    expect(s.connection.status).toBe('active');

    await setFault(ws.agent, slackConn.id, 'rate_limited');
    s = (await ws.agent.post('/v1/integrations/slack/test').expect(200)).body;
    expect(s.deliveries[0].status).toBe('queued');
    await flushRetries();
    await flushRetries();
    s = (await ws.agent.get('/v1/integrations/slack').expect(200)).body;
    expect(s.deliveries[0].status).toBe('sent');

    await setFault(ws.agent, slackConn.id, 'token_revoked');
    s = (await ws.agent.post('/v1/integrations/slack/test').expect(200)).body;
    expect(s.deliveries[0]).toMatchObject({ status: 'failed', errorCode: 'token_revoked' });
    expect(s.connection.status).toBe('expired');
  });
});

describe('Suivi de livraison des emails (webhook signé)', () => {
  async function sentCommunication() {
    const job = await createPublishedJob(ws);
    const c = await createCandidate(ws, { jobId: job.id, email: email() });
    const appId = c.applications[0]!.id;
    await recruiter.agent.raw
      .post(`/v1/applications/${appId}/emails`)
      .set({ 'x-requested-with': 'talentflow', 'idempotency-key': `mail-${Date.now()}-${Math.random()}` })
      .send({ subject: 'Bonjour', body: 'Merci pour votre candidature.' })
      .expect(201);
    await ctx.flushOutbox();
    const { rows } = await ctx.owner.query<{ id: string; provider_id: string }>("SELECT id, provider_id FROM communications WHERE application_id = $1 AND status = 'sent'", [appId]);
    return rows[0]!;
  }
  const post = (body: object, signature?: string) =>
    ctx.agent().raw.post('/v1/webhooks/email').set({ 'content-type': 'application/json', ...(signature ? { 'x-talentflow-signature': signature } : {}) }).send(JSON.stringify(body));

  it('authentifie, déduplique et fait avancer le statut sans retour en arrière', async () => {
    const secret = ctx.app.get(WebhooksService).secret;
    const comm = await sentCommunication();
    const event = { id: `evt-${Date.now()}`, type: 'delivered', providerId: comm.provider_id, occurredAt: new Date().toISOString() };
    const raw = JSON.stringify(event);
    await post(event).expect(401);
    await post(event, signWebhook('mauvais-secret-de-test', raw)).expect(401);
    await post(event, signWebhook(secret, raw, Date.now() - 10 * 60_000)).expect(401);
    expect((await post(event, signWebhook(secret, raw)).expect(200)).body.status).toBe('processed');
    expect((await post(event, signWebhook(secret, raw)).expect(200)).body.status).toBe('duplicate');
    let { rows } = await ctx.owner.query<{ status: string }>('SELECT status FROM communications WHERE id = $1', [comm.id]);
    expect(rows[0]!.status).toBe('delivered');
    const bounce = { id: `evt-b-${Date.now()}`, type: 'bounced', providerId: comm.provider_id, occurredAt: new Date().toISOString(), reason: 'mailbox full' };
    await post(bounce, signWebhook(secret, JSON.stringify(bounce))).expect(200);
    ({ rows } = await ctx.owner.query<{ status: string }>('SELECT status FROM communications WHERE id = $1', [comm.id]));
    expect(rows[0]!.status).toBe('bounced');
    const late = { id: `evt-l-${Date.now()}`, type: 'delivered', providerId: comm.provider_id, occurredAt: new Date().toISOString() };
    expect((await post(late, signWebhook(secret, JSON.stringify(late))).expect(200)).body.status).toBe('ignored');
  });
});

describe('Diffusion des offres (stratégie LinkedIn compatible)', () => {
  it('liens suivis par canal : la source de la candidature suit le lien', async () => {
    const job = await createPublishedJob(ws);
    const dist = (await recruiter.agent.get(`/v1/jobs/${job.id}/distribution`).expect(200)).body;
    const linkedin = dist.links.find((l: { channel: string }) => l.channel === 'linkedin');
    expect(linkedin.url).toBe(`${WEB}/careers/${ws.slug}/${job.publicSlug}?canal=linkedin`);
    await ctx
      .agent()
      .upload(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}/applications`, { firstName: 'Léon', lastName: 'Martin', email: email(), channel: 'linkedin' }, { name: 'cv.pdf', content: Buffer.from('%PDF-1.4\n%%EOF\n') })
      .expect(202);
    await ctx
      .agent()
      .upload(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}/applications`, { firstName: 'Ana', lastName: 'Lopez', email: email(), channel: 'inconnu' }, { name: 'cv.pdf', content: Buffer.from('%PDF-1.4\n%%EOF\n') })
      .expect(202);
    const after = (await recruiter.agent.get(`/v1/jobs/${job.id}/distribution`).expect(200)).body;
    expect(after.links.find((l: { channel: string }) => l.channel === 'linkedin').applications).toBe(1);
    expect(after.links.find((l: { channel: string }) => l.channel === 'direct').applications).toBe(1);
    await interviewer.agent.get(`/v1/jobs/${job.id}/distribution`).expect(403);
    await other.agent.get(`/v1/jobs/${job.id}/distribution`).expect(404);
  });

  it('flux XML : offres publiées uniquement, contenu échappé', async () => {
    await createPublishedJob(ws, { title: 'Chef·fe de projet <R&D>' });
    await ws.agent.post('/v1/jobs', { title: 'Brouillon secret', employmentType: 'cdi' }).expect(201);
    const res = await ctx.agent().get(`/v1/public/careers/${ws.slug}/jobs.xml`).expect(200);
    expect(res.headers['content-type']).toContain('application/xml');
    const xml = res.text;
    expect(xml).toContain('<title>Chef·fe de projet &lt;R&amp;D&gt;</title>');
    expect(xml).toContain('?canal=job_board');
    expect(xml).not.toContain('Brouillon secret');
    expect(xml).not.toMatch(/salary|45000/);
    await ctx.agent().get('/v1/public/careers/inexistant/jobs.xml').expect(404);
  });
});
