import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  auditActions,
  createTestContext,
  createWorkspace,
  lastTokenFor,
  unique,
  type TestContext,
} from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

describe('US-01.2 — Inviter un membre et attribuer un rôle', () => {
  it('envoie une invitation à durée limitée, visible « En attente »', async () => {
    const ws = await createWorkspace(ctx);
    const email = `${unique('bob')}@example.test`;
    const res = await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role: 'recruiter' }).expect(201);

    expect(res.body).toMatchObject({ email, role: 'recruiter', status: 'pending' });
    const ttlDays = (Date.parse(res.body.expiresAt) - Date.now()) / 86_400_000;
    expect(ttlDays).toBeGreaterThan(6.9);
    expect(ttlDays).toBeLessThanOrEqual(7);

    const list = (await ws.agent.get(`/v1/tenants/${ws.tenantId}/invitations`).expect(200)).body;
    expect(list.map((i: { email: string }) => i.email)).toContain(email);

    await ctx.flushOutbox();
    expect(lastTokenFor(ctx, 'email.invitation', email)).toBeTruthy();
    expect(await auditActions(ctx, ws.tenantId)).toContain('member.invited');
  });

  it("active le membership avec le rôle de l'invitation à l'acceptation", async () => {
    const ws = await createWorkspace(ctx);
    const member = await addMember(ctx, ws, 'hiring_manager');
    const me = (await member.agent.get('/v1/me').expect(200)).body;
    expect(me.tenant.id).toBe(ws.tenantId);
    expect(me.role).toBe('hiring_manager');
    expect(me.permissions).not.toContain('members.invite');

    const list = (await ws.agent.get(`/v1/tenants/${ws.tenantId}/invitations`).expect(200)).body;
    expect(list.map((i: { email: string }) => i.email)).not.toContain(member.email);
  });

  it("refuse à un Interviewer les routes d'administration (403) et journalise la tentative", async () => {
    const ws = await createWorkspace(ctx);
    const interviewer = await addMember(ctx, ws, 'interviewer');

    const res = await interviewer.agent
      .post(`/v1/tenants/${ws.tenantId}/invitations`, { email: 'x@example.test', role: 'admin' })
      .expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    await interviewer.agent.get(`/v1/tenants/${ws.tenantId}/members`).expect(403);
    await interviewer.agent.patch('/v1/tenant', { name: 'Piratée' }).expect(403);

    const { rows } = await ctx.owner.query(
      `SELECT actor_id, metadata FROM audit_events WHERE tenant_id = $1 AND action = 'permission.denied' ORDER BY created_at`,
      [ws.tenantId],
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ actor_id: interviewer.userId, metadata: { permission: 'members.invite', role: 'interviewer' } });
  });

  it('refuse une invitation pour un membre déjà actif ou une invitation déjà en attente', async () => {
    const ws = await createWorkspace(ctx);
    const member = await addMember(ctx, ws, 'recruiter');

    const already = await ws.agent
      .post(`/v1/tenants/${ws.tenantId}/invitations`, { email: member.email, role: 'admin' })
      .expect(409);
    expect(already.body.error.code).toBe('ALREADY_MEMBER');

    const email = `${unique('pending')}@example.test`;
    await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role: 'interviewer' }).expect(201);
    const dup = await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role: 'interviewer' }).expect(409);
    expect(dup.body.error.code).toBe('INVITATION_PENDING');
  });

  it("une invitation révoquée ne peut plus être acceptée", async () => {
    const ws = await createWorkspace(ctx);
    const email = `${unique('revoked')}@example.test`;
    const inv = (await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role: 'interviewer' })).body;
    await ctx.flushOutbox();
    const token = lastTokenFor(ctx, 'email.invitation', email);

    await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations/${inv.id}/revoke`).expect(204);
    const res = await ctx
      .agent()
      .post('/v1/invitations/accept', { token, name: 'Revoked', password: 'mot-de-passe-membre' })
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_INVITATION');
    expect(await auditActions(ctx, ws.tenantId)).toContain('member.invitation_revoked');
  });

  it('une invitation expirée renvoie 410, et le renvoi émet un nouveau lien valide', async () => {
    const ws = await createWorkspace(ctx);
    const email = `${unique('expired')}@example.test`;
    const inv = (await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role: 'interviewer' })).body;
    await ctx.flushOutbox();
    const oldToken = lastTokenFor(ctx, 'email.invitation', email);
    await ctx.owner.query(`UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [inv.id]);

    const res = await ctx.agent().post('/v1/invitations/preview', { token: oldToken }).expect(410);
    expect(res.body.error.code).toBe('INVITATION_EXPIRED');

    // L'invitation échue n'empêche pas d'en émettre une nouvelle.
    await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role: 'interviewer' }).expect(201);
    await ctx.flushOutbox();
    const newToken = lastTokenFor(ctx, 'email.invitation', email);
    expect(newToken).not.toBe(oldToken);
    await ctx.agent().post('/v1/invitations/preview', { token: newToken }).expect(200);
  });

  it("un compte existant rejoint un second espace avec son mot de passe et peut basculer entre les deux", async () => {
    const wsA = await createWorkspace(ctx);
    const wsB = await createWorkspace(ctx);
    await wsB.agent.post(`/v1/tenants/${wsB.tenantId}/invitations`, { email: wsA.email, role: 'recruiter' }).expect(201);
    await ctx.flushOutbox();
    const token = lastTokenFor(ctx, 'email.invitation', wsA.email);

    const preview = (await ctx.agent().post('/v1/invitations/preview', { token }).expect(200)).body;
    expect(preview).toMatchObject({ email: wsA.email, role: 'recruiter', accountExists: true });

    // Sans mot de passe ni session de ce compte : refus.
    await ctx.agent().post('/v1/invitations/accept', { token }).expect(401);
    await ctx.agent().post('/v1/invitations/accept', { token, password: 'mauvais-mot-de-passe' }).expect(401);

    const agent = ctx.agent();
    await agent.post('/v1/invitations/accept', { token, password: wsA.password }).expect(200);
    const me = (await agent.get('/v1/me').expect(200)).body;
    expect(me.tenant.id).toBe(wsB.tenantId);
    expect(me.role).toBe('recruiter');
    expect(me.tenants.map((t: { id: string }) => t.id).sort()).toEqual([wsA.tenantId, wsB.tenantId].sort());

    await agent.post('/v1/auth/switch-tenant', { tenantId: wsA.tenantId }).expect(200);
    expect((await agent.get('/v1/me')).body).toMatchObject({ role: 'admin', tenant: { id: wsA.tenantId } });
  });

  it("change le rôle d'un membre et journalise le changement", async () => {
    const ws = await createWorkspace(ctx);
    const member = await addMember(ctx, ws, 'interviewer');
    const res = await ws.agent
      .patch(`/v1/tenants/${ws.tenantId}/members/${member.membershipId}`, { role: 'recruiter' })
      .expect(200);
    expect(res.body.role).toBe('recruiter');
    // Le nouveau rôle s'applique immédiatement à la session existante.
    expect((await member.agent.get('/v1/me')).body.role).toBe('recruiter');

    const { rows } = await ctx.owner.query(
      `SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'member.role_changed'`,
      [ws.tenantId],
    );
    expect(rows[0].metadata).toEqual({ from: 'interviewer', to: 'recruiter' });
  });

  it("l'espace conserve toujours au moins un Admin actif", async () => {
    const ws = await createWorkspace(ctx);
    const res = await ws.agent
      .patch(`/v1/tenants/${ws.tenantId}/members/${ws.membershipId}`, { role: 'recruiter' })
      .expect(409);
    expect(res.body.error.code).toBe('LAST_ADMIN');

    const self = await ws.agent.post(`/v1/tenants/${ws.tenantId}/members/${ws.membershipId}/disable`).expect(409);
    expect(self.body.error.code).toBe('CANNOT_DISABLE_SELF');

    // Avec un second Admin, la rétrogradation devient possible.
    await addMember(ctx, ws, 'admin');
    await ws.agent.patch(`/v1/tenants/${ws.tenantId}/members/${ws.membershipId}`, { role: 'recruiter' }).expect(200);
  });

  it('désactiver un membre révoque immédiatement ses sessions ; son historique reste attribué', async () => {
    const ws = await createWorkspace(ctx);
    const member = await addMember(ctx, ws, 'recruiter');
    await member.agent.get('/v1/me').expect(200);

    await ws.agent.post(`/v1/tenants/${ws.tenantId}/members/${member.membershipId}/disable`).expect(200);
    await member.agent.get('/v1/me').expect(401);

    const { rows } = await ctx.owner.query(
      'SELECT count(*)::int AS open FROM sessions WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL',
      [member.userId, ws.tenantId],
    );
    expect(rows[0].open).toBe(0);

    // Reconnexion impossible tant que le membership est désactivé (aucun autre espace).
    const login = await ctx
      .agent()
      .post('/v1/auth/login', { email: member.email, password: 'mot-de-passe-membre' })
      .expect(403);
    expect(login.body.error.code).toBe('NO_ACTIVE_WORKSPACE');

    // Les événements créés par le membre restent rattachés à son identité.
    const activated = await ctx.owner.query(
      `SELECT 1 FROM audit_events WHERE tenant_id = $1 AND actor_id = $2 AND action = 'member.activated'`,
      [ws.tenantId, member.userId],
    );
    expect(activated.rowCount).toBe(1);

    await ws.agent.post(`/v1/tenants/${ws.tenantId}/members/${member.membershipId}/enable`).expect(200);
    await ctx.agent().post('/v1/auth/login', { email: member.email, password: 'mot-de-passe-membre' }).expect(200);
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['member.disabled', 'member.enabled']));
  });
});
