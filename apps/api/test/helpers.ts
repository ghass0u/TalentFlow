import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { MailerService } from '../src/outbox/mailer.service';
import { OutboxProcessor } from '../src/outbox/outbox.processor';
import type { CandidateEmail, OutboxMessage } from '../src/outbox/outbox.service';

/** Remplace l'envoi SMTP : les messages sont capturés pour que les tests lisent les liens. */
export class FakeMailer {
  sent: (OutboxMessage | CandidateEmail)[] = [];
  /** Simule une panne du fournisseur. */
  failing = false;
  private readonly real = new MailerService({ WEB_ORIGIN: 'http://localhost:3000', SMTP_HOST: 'localhost', SMTP_PORT: 1 } as never);
  async send(message: OutboxMessage | CandidateEmail) {
    if (this.failing) throw new Error('SMTP indisponible');
    this.sent.push(structuredClone(message));
    return `fake-${this.sent.length}`;
  }
  /** Rendu réel (sujet, texte, invitation .ics) pour vérifier le contenu. */
  render(message: OutboxMessage | CandidateEmail) {
    return this.real.render(message);
  }
}

const CSRF = { 'x-requested-with': 'talentflow' };

/** Agent HTTP qui conserve les cookies et ajoute l'en-tête CSRF aux mutations. */
function wrapAgent(raw: ReturnType<typeof request.agent>) {
  return {
    raw,
    get: (url: string) => raw.get(url),
    post: (url: string, body?: object) => raw.post(url).set(CSRF).send(body ?? {}),
    patch: (url: string, body?: object) => raw.patch(url).set(CSRF).send(body ?? {}),
    put: (url: string, body?: object) => raw.put(url).set(CSRF).send(body ?? {}),
    delete: (url: string) => raw.delete(url).set(CSRF),
    /** Envoi multipart : champs texte + fichier facultatif. */
    upload: (url: string, fields: Record<string, string>, file?: { name: string; content: Buffer }, headers: Record<string, string> = {}) => {
      let req = raw.post(url).set(CSRF).set(headers);
      for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
      if (file) req = req.attach('cv', file.content, file.name);
      return req;
    },
  };
}
export type Agent = ReturnType<typeof wrapAgent>;

export interface TestContext {
  app: INestApplication;
  mailer: FakeMailer;
  /** Connexion propriétaire (contourne la RLS) pour préparer ou inspecter les données. */
  owner: pg.Pool;
  /** Connexion du rôle applicatif (soumise à la RLS). */
  appRole: pg.Pool;
  flushOutbox(): Promise<void>;
  agent(): Agent;
  close(): Promise<void>;
}

export async function createTestContext(): Promise<TestContext> {
  const mailer = new FakeMailer();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailerService)
    .useValue(mailer)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error'], rawBody: true });
  configureApp(app);
  await app.init();

  const owner = new pg.Pool({ connectionString: process.env.DATABASE_OWNER_URL, max: 2 });
  const appRole = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const processor = app.get(OutboxProcessor);

  return {
    app,
    mailer,
    owner,
    appRole,
    flushOutbox: async () => {
      while ((await processor.processBatch()) > 0) {
        /* jusqu'à épuisement */
      }
    },
    agent: () => wrapAgent(request.agent(app.getHttpServer())),
    close: async () => {
      await app.close();
      await owner.end();
      await appRole.end();
    },
  };
}

export const unique = (prefix: string) => `${prefix}-${randomBytes(4).toString('hex')}`;

export function lastTokenFor(ctx: TestContext, type: OutboxMessage['type'], to: string): string {
  const msg = [...ctx.mailer.sent].reverse().find((m) => m.type === type && 'to' in m.payload && m.payload.to === to);
  if (!msg || !('token' in msg.payload)) throw new Error(`Aucun email ${type} pour ${to}`);
  return msg.payload.token;
}

export interface Workspace {
  agent: Agent;
  tenantId: string;
  userId: string;
  membershipId: string;
  email: string;
  password: string;
  slug: string;
}

/** Inscription complète (demande + confirmation) : retourne un Admin connecté. */
export async function createWorkspace(ctx: TestContext, opts: { slug?: string; email?: string } = {}): Promise<Workspace> {
  const slug = opts.slug ?? unique('org');
  const email = opts.email ?? `${unique('admin')}@example.test`;
  const password = 'mot-de-passe-de-test';
  const agent = ctx.agent();
  await agent
    .post('/v1/auth/signup', { name: 'Admin Test', email, password, organizationName: `Org ${slug}`, slug })
    .expect(202);
  await ctx.flushOutbox();
  await agent.post('/v1/auth/signup/confirm', { token: lastTokenFor(ctx, 'email.signup_confirmation', email) }).expect(200);
  const me = (await agent.get('/v1/me').expect(200)).body;
  const members = (await agent.get(`/v1/tenants/${me.tenant.id}/members`).expect(200)).body;
  return { agent, tenantId: me.tenant.id, userId: me.user.id, membershipId: members[0].id, email, password, slug };
}

export type MemberRole = 'admin' | 'recruiter' | 'hiring_manager' | 'interviewer';

/** Invite un nouveau compte et lui fait accepter l'invitation. */
export async function addMember(ctx: TestContext, ws: Workspace, role: MemberRole) {
  const email = `${unique(role)}@example.test`;
  await ws.agent.post(`/v1/tenants/${ws.tenantId}/invitations`, { email, role }).expect(201);
  await ctx.flushOutbox();
  const agent = ctx.agent();
  await agent
    .post('/v1/invitations/accept', {
      token: lastTokenFor(ctx, 'email.invitation', email),
      name: `Membre ${role}`,
      password: 'mot-de-passe-membre',
    })
    .expect(200);
  const me = (await agent.get('/v1/me').expect(200)).body;
  const members = (await ws.agent.get(`/v1/tenants/${ws.tenantId}/members`).expect(200)).body as {
    id: string;
    userId: string;
  }[];
  const membershipId = members.find((m) => m.userId === me.user.id)!.id;
  return { agent, email, userId: me.user.id as string, membershipId };
}

export async function auditActions(ctx: TestContext, tenantId: string): Promise<string[]> {
  const { rows } = await ctx.owner.query<{ action: string }>(
    'SELECT action FROM audit_events WHERE tenant_id = $1 ORDER BY created_at, id',
    [tenantId],
  );
  return rows.map((r) => r.action);
}

// ─── Fixtures recrutement ─────────────────────────────────────────────────────

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
/** PDF valide contenant la signature de test antivirus EICAR. */
export const EICAR = Buffer.concat([PDF, Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')]);

export const completeJob = {
  title: 'Développeur·se backend',
  department: 'Tech',
  location: 'Lyon',
  workplaceType: 'hybrid',
  employmentType: 'cdi',
  description: 'Vous rejoindrez une équipe de 6 personnes.\nStack : Node.js, PostgreSQL.',
  salaryMin: 45000,
  salaryMax: 55000,
  currency: 'EUR',
  salaryPeriod: 'yearly',
};

export async function createPublishedJob(ws: Workspace, overrides: Record<string, unknown> = {}) {
  const job = (await ws.agent.post('/v1/jobs', { ...completeJob, ...overrides }).expect(201)).body;
  return (await ws.agent.post(`/v1/jobs/${job.id}/publish`).expect(200)).body as {
    id: string;
    publicSlug: string;
    publicUrl: string;
    version: number;
    stages: { id: string; key: string; category: string }[];
  };
}

export async function sourceId(ws: Workspace, key: string): Promise<string> {
  const list = (await ws.agent.get('/v1/sources').expect(200)).body as { id: string; name: string }[];
  const names: Record<string, string> = { manual: 'Ajout manuel', careers_page: 'Page carrière', referral: 'Cooptation' };
  return list.find((s) => s.name === names[key])!.id;
}

export async function createCandidate(ws: Workspace, fields: Record<string, string> = {}) {
  const res = await ws.agent
    .upload('/v1/candidates', {
      firstName: 'Camille',
      lastName: unique('Durand'),
      sourceId: await sourceId(ws, 'manual'),
      privacyInfoStatus: 'to_inform',
      ...fields,
    })
    .expect(201);
  return res.body as { id: string; version: number; applications: { id: string; version: number; stage: { id: string } }[] };
}

// ─── Fixtures collaboration ───────────────────────────────────────────────────

/** Date murale (Europe/Paris) décalée de `days` jours par rapport à aujourd'hui. */
export function parisDate(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(d);
}

export function interviewInput(participantIds: string[], overrides: Record<string, unknown> = {}) {
  return {
    kind: 'video',
    date: parisDate(3),
    time: '14:30',
    durationMinutes: 45,
    timezone: 'Europe/Paris',
    meetingUrl: 'https://visio.example.test/abc',
    instructions: 'Approfondir l’expérience PostgreSQL.',
    participantIds,
    ...overrides,
  };
}
