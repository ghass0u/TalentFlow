import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditActions, createTestContext, createWorkspace, lastTokenFor, unique, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

const signupBody = (overrides: Record<string, string> = {}) => ({
  name: 'Alice Martin',
  email: `${unique('alice')}@example.test`,
  password: 'mot-de-passe-solide',
  organizationName: 'Acme',
  slug: unique('acme'),
  ...overrides,
});

describe('US-01.1 — Créer un workspace organisation', () => {
  it("crée le tenant, le compte et l'Admin propriétaire à la confirmation de l'email", async () => {
    const body = signupBody({ email: `  ${unique('Alice')}@Example.TEST ` });
    const normalized = body.email.trim().toLowerCase();
    const agent = ctx.agent();

    await agent.post('/v1/auth/signup', body).expect(202);

    // Aucun tenant tant que l'email n'est pas confirmé.
    const before = await ctx.owner.query('SELECT 1 FROM tenants WHERE slug = $1', [body.slug]);
    expect(before.rowCount).toBe(0);

    await ctx.flushOutbox();
    const token = lastTokenFor(ctx, 'email.signup_confirmation', normalized);
    await agent.post('/v1/auth/signup/confirm', { token }).expect(200);

    const me = (await agent.get('/v1/me').expect(200)).body;
    expect(me.user.email).toBe(normalized);
    expect(me.role).toBe('admin');
    expect(me.tenant).toMatchObject({ slug: body.slug, name: 'Acme', locale: 'fr', timezone: 'Europe/Paris' });
    expect(await auditActions(ctx, me.tenant.id)).toEqual(['tenant.created', 'member.activated']);
  });

  it('le lien de confirmation est à usage unique', async () => {
    const body = signupBody();
    const agent = ctx.agent();
    await agent.post('/v1/auth/signup', body).expect(202);
    await ctx.flushOutbox();
    const token = lastTokenFor(ctx, 'email.signup_confirmation', body.email);
    await agent.post('/v1/auth/signup/confirm', { token }).expect(200);
    const res = await ctx.agent().post('/v1/auth/signup/confirm', { token }).expect(400);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('refuse un lien de confirmation expiré', async () => {
    const body = signupBody();
    await ctx.agent().post('/v1/auth/signup', body).expect(202);
    await ctx.flushOutbox();
    await ctx.owner.query(`UPDATE signup_requests SET expires_at = now() - interval '1 minute' WHERE email = $1`, [
      body.email,
    ]);
    const token = lastTokenFor(ctx, 'email.signup_confirmation', body.email);
    const res = await ctx.agent().post('/v1/auth/signup/confirm', { token }).expect(400);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
  });

  it('refuse un identifiant technique (slug) déjà utilisé, sans exposer le tenant existant', async () => {
    const ws = await createWorkspace(ctx);
    const res = await ctx.agent().post('/v1/auth/signup', signupBody({ slug: ws.slug })).expect(409);
    expect(res.body).toEqual({
      error: {
        code: 'SLUG_TAKEN',
        message: expect.any(String),
        fields: { slug: [expect.any(String)] },
      },
    });
    expect(JSON.stringify(res.body)).not.toContain(ws.tenantId);
  });

  it('refuse le doublon de slug à la confirmation si deux inscriptions concurrentes le visent', async () => {
    const slug = unique('race');
    const a = signupBody({ slug });
    const b = signupBody({ slug });
    await ctx.agent().post('/v1/auth/signup', a).expect(202);
    await ctx.agent().post('/v1/auth/signup', b).expect(202);
    await ctx.flushOutbox();

    await ctx.agent().post('/v1/auth/signup/confirm', { token: lastTokenFor(ctx, 'email.signup_confirmation', a.email) }).expect(200);
    const res = await ctx
      .agent()
      .post('/v1/auth/signup/confirm', { token: lastTokenFor(ctx, 'email.signup_confirmation', b.email) })
      .expect(409);
    expect(res.body.error.code).toBe('SLUG_TAKEN');

    // Création atomique : aucun compte orphelin pour la seconde inscription.
    const orphan = await ctx.owner.query('SELECT 1 FROM users WHERE email = $1', [b.email]);
    expect(orphan.rowCount).toBe(0);
  });

  it("ne révèle pas qu'un compte existe déjà pour l'email", async () => {
    const ws = await createWorkspace(ctx);
    const res = await ctx.agent().post('/v1/auth/signup', signupBody({ email: ws.email })).expect(202);
    expect(res.body).toEqual({ status: 'confirmation_sent' });
    await ctx.flushOutbox();
    expect(ctx.mailer.sent.at(-1)).toMatchObject({ type: 'email.account_exists', payload: { to: ws.email } });
  });

  it('valide les champs et retourne les erreurs par champ', async () => {
    const res = await ctx
      .agent()
      .post('/v1/auth/signup', { name: '', email: 'pas-un-email', password: 'court', organizationName: 'A', slug: '-x' })
      .expect(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['email', 'name', 'organizationName', 'password', 'slug']);
  });

  it("permet à l'Admin de définir nom, fuseau et langue de l'organisation", async () => {
    const ws = await createWorkspace(ctx);
    const res = await ws.agent
      .patch('/v1/tenant', { name: 'Acme France', timezone: 'America/Montreal', locale: 'en' })
      .expect(200);
    expect(res.body).toMatchObject({ name: 'Acme France', timezone: 'America/Montreal', locale: 'en' });

    const bad = await ws.agent.patch('/v1/tenant', { timezone: 'Mars/Olympus' }).expect(422);
    expect(bad.body.error.fields.timezone).toBeDefined();
    expect(await auditActions(ctx, ws.tenantId)).toContain('tenant.settings_updated');
  });
});

describe('Connexion et sessions', () => {
  it('connecte avec les bons identifiants et refuse les mauvais avec un message générique', async () => {
    const ws = await createWorkspace(ctx);
    const agent = ctx.agent();
    await agent.post('/v1/auth/login', { email: ws.email.toUpperCase(), password: ws.password }).expect(200);
    await agent.get('/v1/me').expect(200);

    const wrong = await ctx.agent().post('/v1/auth/login', { email: ws.email, password: 'mauvais' }).expect(401);
    const unknown = await ctx
      .agent()
      .post('/v1/auth/login', { email: 'inconnu@example.test', password: 'mauvais' })
      .expect(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('la déconnexion révoque la session côté serveur', async () => {
    const ws = await createWorkspace(ctx);
    const cookie = (await ctx.agent().post('/v1/auth/login', { email: ws.email, password: ws.password })).headers[
      'set-cookie'
    ] as unknown as string[];
    const agent = ctx.agent();
    await agent.raw.get('/v1/me').set('Cookie', cookie).expect(200);
    await agent.raw.post('/v1/auth/logout').set('Cookie', cookie).set('x-requested-with', 'talentflow').expect(204);
    // Réutiliser l'ancien cookie ne fonctionne plus.
    await ctx.agent().raw.get('/v1/me').set('Cookie', cookie).expect(401);
  });

  it('les routes privées exigent une session', async () => {
    const res = await ctx.agent().get('/v1/me').expect(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });
});

describe('Protection CSRF', () => {
  it("refuse une mutation sans l'en-tête dédié", async () => {
    const res = await ctx.agent().raw.post('/v1/auth/login').send({ email: 'a@b.co', password: 'x' }).expect(403);
    expect(res.body.error.code).toBe('CSRF_REJECTED');
  });

  it('refuse une mutation venant d’une autre origine', async () => {
    await ctx
      .agent()
      .raw.post('/v1/auth/login')
      .set('x-requested-with', 'talentflow')
      .set('origin', 'https://site-malveillant.test')
      .send({ email: 'a@b.co', password: 'x' })
      .expect(403);
  });
});
