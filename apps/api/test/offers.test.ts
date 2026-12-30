import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbService } from '../src/db/db.service';
import { AnonymizationService } from '../src/governance/anonymization.service';
import { OffersService } from '../src/offers/offers.service';
import {
  addMember,
  auditActions,
  createCandidate,
  createPublishedJob,
  createTestContext,
  createWorkspace,
  type TestContext,
  type Workspace,
} from './helpers';

let ctx: TestContext;
let ws: Workspace;
let other: Workspace;
let recruiter: Awaited<ReturnType<typeof addMember>>;
let hm: Awaited<ReturnType<typeof addMember>>;
let teamHm: Awaited<ReturnType<typeof addMember>>;
let interviewer: Awaited<ReturnType<typeof addMember>>;

const email = () => `${Math.random().toString(36).slice(2)}@candidat.test`;
const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(Date.now() + offset * 86_400_000));
const terms = (overrides: Record<string, unknown> = {}) => ({
  salaryAmount: 52000,
  currency: 'EUR',
  salaryPeriod: 'yearly',
  variableAmount: 3000,
  contractType: 'cdi',
  startDate: day(45),
  validUntil: day(7),
  location: 'Lyon',
  benefits: 'Tickets restaurant\nMutuelle prise en charge à 60 %',
  note: 'Fourchette validée par la direction',
  ...overrides,
});

beforeAll(async () => {
  ctx = await createTestContext();
  ws = await createWorkspace(ctx);
  other = await createWorkspace(ctx);
  recruiter = await addMember(ctx, ws, 'recruiter');
  hm = await addMember(ctx, ws, 'hiring_manager');
  teamHm = await addMember(ctx, ws, 'hiring_manager');
  interviewer = await addMember(ctx, ws, 'interviewer');
});
afterAll(async () => {
  await ctx.close();
});

type Job = Awaited<ReturnType<typeof createPublishedJob>>;
const stageOf = (job: Job, key: string) => job.stages.find((s) => s.key === key)!.id;

async function applicationAt(job: Job, key: string, fields: Record<string, string> = {}) {
  const c = await createCandidate(ws, { jobId: job.id, email: email(), ...fields });
  const app = c.applications[0]!;
  if (key !== 'new') {
    await recruiter.agent.post(`/v1/applications/${app.id}/stage-transitions`, { toStageId: stageOf(job, key), expectedVersion: app.version }).expect(200);
  }
  return app.id;
}

async function setup() {
  const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
  await ws.agent.post(`/v1/jobs/${job.id}/team`, { userId: teamHm.userId }).expect(200);
  const applicationId = await applicationAt(job, 'offer');
  return { job, applicationId };
}

/** Création → validation par le HM → envoi : renvoie l'offre envoyée. */
async function sentOffer(applicationId: string) {
  let offer = (await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(201)).body;
  offer = (await recruiter.agent.post(`/v1/offers/${offer.id}/submit`, { expectedVersion: offer.version }).expect(200)).body;
  offer = (await hm.agent.post(`/v1/offers/${offer.id}/approval`, { expectedVersion: offer.version, decision: 'approve' }).expect(200)).body;
  offer = (await recruiter.agent.post(`/v1/offers/${offer.id}/send`, { expectedVersion: offer.version, channel: 'email', sentOn: day(0) }).expect(200)).body;
  return offer;
}

const appStatus = async (applicationId: string) => (await recruiter.agent.get(`/v1/applications/${applicationId}`).expect(200)).body;

describe('US-13.1 — Proposition d’embauche', () => {
  it('exige une candidature à l’étape « Offre » et des montants valides', async () => {
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
    const early = await applicationAt(job, 'screening');
    const res = await recruiter.agent.post(`/v1/applications/${early}/offers`, terms()).expect(409);
    expect(res.body.error.code).toBe('NOT_AT_OFFER_STAGE');
    const list = (await recruiter.agent.get(`/v1/applications/${early}/offers`).expect(200)).body;
    expect(list).toMatchObject({ canCreate: false, blocker: expect.stringContaining('étape « Offre »') });

    const ready = await applicationAt(job, 'offer');
    const invalid = await recruiter.agent.post(`/v1/applications/${ready}/offers`, terms({ salaryAmount: -5, currency: undefined, salaryPeriod: undefined })).expect(422);
    expect(Object.keys(invalid.body.error.fields).sort()).toEqual(['currency', 'salaryAmount', 'salaryPeriod']);
    await recruiter.agent.post(`/v1/applications/${ready}/offers`, terms({ validUntil: day(-3) })).expect(422);
  });

  it('crée un brouillon versionné avec son document, une seule proposition en cours', async () => {
    const { applicationId } = await setup();
    const offer = (await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(201)).body;
    expect(offer).toMatchObject({ status: 'draft', current: { number: 1, terms: { salaryAmount: 52000, currency: 'EUR', contractType: 'cdi' } } });
    expect(offer.can).toMatchObject({ edit: true, submit: true, approve: false, send: false });
    const dup = await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(409);
    expect(dup.body.error.code).toBe('OFFER_ALREADY_OPEN');
    const pdf = await recruiter.agent.get(`/v1/offers/${offer.id}/versions/1/document`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['cache-control']).toContain('no-store');
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['offer.created', 'offer.document_downloaded']));
    const { rows } = await ctx.owner.query<{ metadata: object }>("SELECT metadata FROM audit_events WHERE action = 'offer.created' AND resource_id = $1", [offer.id]);
    expect(JSON.stringify(rows[0]!.metadata)).not.toMatch(/52000|EUR/);
  });

  it('validation par le Hiring Manager de l’offre, jamais par l’auteur ; demande de modifications', async () => {
    const { applicationId } = await setup();
    let offer = (await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(201)).body;
    await recruiter.agent.post(`/v1/offers/${offer.id}/send`, { expectedVersion: offer.version, channel: 'email', sentOn: day(0) }).expect(409);
    offer = (await recruiter.agent.post(`/v1/offers/${offer.id}/submit`, { expectedVersion: offer.version }).expect(200)).body;
    expect(offer.status).toBe('pending_approval');
    // Notification au HM (et aux Admins), pas à l'auteur.
    const notifs = (await hm.agent.get('/v1/notifications').expect(200)).body.items;
    expect(notifs.some((n: { type: string; link: string }) => n.type === 'offer.approval_requested' && n.link.includes(applicationId))).toBe(true);
    // Le Recruteur n'a pas le droit de valider ; l'Admin auteur non plus (403 explicite).
    await recruiter.agent.post(`/v1/offers/${offer.id}/approval`, { expectedVersion: offer.version, decision: 'approve' }).expect(403);
    // Un HM membre de l'équipe mais pas responsable ne voit pas la rémunération.
    await teamHm.agent.get(`/v1/offers/${offer.id}`).expect(404);
    await hm.agent.post(`/v1/offers/${offer.id}/approval`, { expectedVersion: offer.version, decision: 'reject' }).expect(422);
    offer = (await hm.agent.post(`/v1/offers/${offer.id}/approval`, { expectedVersion: offer.version, decision: 'reject', comment: 'Revoir le variable' }).expect(200)).body;
    expect(offer.status).toBe('draft');
    expect(offer.events[0]).toMatchObject({ type: 'changes_requested', comment: 'Revoir le variable' });
    offer = (await recruiter.agent.post(`/v1/offers/${offer.id}/submit`, { expectedVersion: offer.version }).expect(200)).body;
    const asHm = (await hm.agent.get(`/v1/offers/${offer.id}`).expect(200)).body;
    expect(asHm.can).toMatchObject({ approve: true, edit: false, send: false });
    offer = (await hm.agent.post(`/v1/offers/${offer.id}/approval`, { expectedVersion: offer.version, decision: 'approve' }).expect(200)).body;
    expect(offer).toMatchObject({ status: 'approved', approvedBy: hm.userId });
  });

  it('l’Admin auteur ne valide pas sa propre proposition', async () => {
    const job = await createPublishedJob(ws);
    const c = await createCandidate(ws, { jobId: job.id, email: email() });
    const app = c.applications[0]!;
    await ws.agent.post(`/v1/applications/${app.id}/stage-transitions`, { toStageId: stageOf(job, 'offer'), expectedVersion: app.version }).expect(200);
    let offer = (await ws.agent.post(`/v1/applications/${app.id}/offers`, terms()).expect(201)).body;
    offer = (await ws.agent.post(`/v1/offers/${offer.id}/submit`, { expectedVersion: offer.version }).expect(200)).body;
    const res = await ws.agent.post(`/v1/offers/${offer.id}/approval`, { expectedVersion: offer.version, decision: 'approve' }).expect(403);
    expect(res.body.error.code).toBe('NOT_APPROVER');
  });

  it('changer les conditions après envoi crée une version et exige une nouvelle validation', async () => {
    const { applicationId } = await setup();
    let offer = await sentOffer(applicationId);
    expect(offer).toMatchObject({ status: 'sent', sentVersion: 1, sentChannel: 'email' });
    offer = (await recruiter.agent.patch(`/v1/offers/${offer.id}`, { expectedVersion: offer.version, terms: terms({ salaryAmount: 55000 }) }).expect(200)).body;
    expect(offer).toMatchObject({ status: 'draft', approvedBy: null, current: { number: 2, changes: ['Rémunération'] }, sentVersion: 1 });
    expect(offer.versions.map((v: { number: number }) => v.number)).toEqual([1, 2]);
    // L'ancienne version reste intacte (append-only, base comprise).
    await expect(ctx.owner.query("UPDATE offer_versions SET terms = '{}' WHERE offer_id = $1", [offer.id])).rejects.toThrow(/append-only/);
    // Sans changement : pas de nouvelle version. Version périmée : conflit.
    const same = (await recruiter.agent.patch(`/v1/offers/${offer.id}`, { expectedVersion: offer.version, terms: terms({ salaryAmount: 55000 }) }).expect(200)).body;
    expect(same.current.number).toBe(2);
    await recruiter.agent.patch(`/v1/offers/${offer.id}`, { expectedVersion: 0, terms: terms() }).expect(409);
  });

  it('acceptée : la candidature passe « Embauché·e » dans la même opération', async () => {
    const { job, applicationId } = await setup();
    const offer = await sentOffer(applicationId);
    await recruiter.agent.post(`/v1/offers/${offer.id}/outcome`, { expectedVersion: offer.version, outcome: 'accepted', decidedOn: day(1) }).expect(422);
    const done = (await recruiter.agent.post(`/v1/offers/${offer.id}/outcome`, { expectedVersion: offer.version, outcome: 'accepted', decidedOn: day(0) }).expect(200)).body;
    expect(done.status).toBe('accepted');
    const app = await appStatus(applicationId);
    expect(app).toMatchObject({ status: 'hired' });
    const jobDto = (await recruiter.agent.get(`/v1/jobs/${job.id}`).expect(200)).body;
    expect(jobDto).toMatchObject({ openings: 1, hired: 1 });
    // Tous les postes pourvus : notification au responsable de l'offre.
    const notifs = (await ws.agent.get('/v1/notifications').expect(200)).body.items;
    expect(notifs.some((n: { type: string }) => n.type === 'job.filled')).toBe(true);
    await recruiter.agent.post(`/v1/offers/${offer.id}/withdraw`, { expectedVersion: done.version, reason: 'other' }).expect(409);
  });

  it('refusée : la candidature passe « Retirée » avec le motif correspondant', async () => {
    const { applicationId } = await setup();
    const offer = await sentOffer(applicationId);
    await recruiter.agent.post(`/v1/offers/${offer.id}/outcome`, { expectedVersion: offer.version, outcome: 'declined', decidedOn: day(0) }).expect(422);
    const done = (
      await recruiter.agent
        .post(`/v1/offers/${offer.id}/outcome`, { expectedVersion: offer.version, outcome: 'declined', decidedOn: day(0), declineReason: 'accepted_other_offer' })
        .expect(200)
    ).body;
    expect(done).toMatchObject({ status: 'declined', declineReason: 'accepted_other_offer' });
    expect(await appStatus(applicationId)).toMatchObject({ status: 'withdrawn' });
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['offer.sent', 'offer.declined']));
  });

  it('une proposition en cours bloque l’embauche ou le refus manuels ; le retrait les débloque', async () => {
    const { job, applicationId } = await setup();
    let offer = (await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(201)).body;
    const app = await appStatus(applicationId);
    const blocked = await recruiter.agent
      .post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: stageOf(job, 'hired'), expectedVersion: app.version })
      .expect(409);
    expect(blocked.body.error.code).toBe('OFFER_IN_PROGRESS');
    offer = (await recruiter.agent.post(`/v1/offers/${offer.id}/withdraw`, { expectedVersion: offer.version, reason: 'position_filled' }).expect(200)).body;
    expect(offer.status).toBe('withdrawn');
    await recruiter.agent
      .post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: stageOf(job, 'rejected'), expectedVersion: app.version, reason: 'position_filled' })
      .expect(200);
  });

  it('expire une proposition envoyée après sa date limite, sans toucher la candidature', async () => {
    const { applicationId } = await setup();
    const offer = await sentOffer(applicationId);
    const later = new Date(Date.now() + 9 * 86_400_000);
    expect(await ctx.app.get(OffersService).expire(later)).toBeGreaterThan(0);
    const after = (await recruiter.agent.get(`/v1/offers/${offer.id}`).expect(200)).body;
    expect(after.status).toBe('expired');
    expect(await appStatus(applicationId)).toMatchObject({ status: 'active' });
    expect(await ctx.app.get(OffersService).expire(later)).toBe(0);
    const notifs = (await recruiter.agent.get('/v1/notifications').expect(200)).body.items;
    expect(notifs.some((n: { type: string }) => n.type === 'offer.expired')).toBe(true);
  });

  it('accès à la rémunération : Interviewer 403, HM d’une autre offre 404, autre tenant 404', async () => {
    const { applicationId } = await setup();
    const offer = (await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(201)).body;
    await interviewer.agent.get(`/v1/applications/${applicationId}/offers`).expect(403);
    await interviewer.agent.get(`/v1/offers/${offer.id}`).expect(403);
    await hm.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(403);
    await hm.agent.patch(`/v1/offers/${offer.id}`, { expectedVersion: offer.version, terms: terms() }).expect(403);
    const otherJob = await createPublishedJob(ws, { hiringManagerId: teamHm.userId });
    const otherApp = await applicationAt(otherJob, 'offer');
    const otherOffer = (await recruiter.agent.post(`/v1/applications/${otherApp}/offers`, terms()).expect(201)).body;
    await hm.agent.get(`/v1/offers/${otherOffer.id}`).expect(404);
    await hm.agent.get(`/v1/offers/${otherOffer.id}/versions/1/document`).expect(404);
    await other.agent.get(`/v1/offers/${offer.id}`).expect(404);
    await other.agent.get(`/v1/applications/${applicationId}/offers`).expect(404);
    await other.agent.post(`/v1/offers/${offer.id}/withdraw`, { expectedVersion: offer.version, reason: 'other' }).expect(404);
    await other.agent.get(`/v1/offers/${offer.id}/versions/1/document`).expect(404);
  });
});

describe('US-13.2 — Clôture du recrutement', () => {
  it('exige une décision explicite par candidature active, puis refuse et écrit à ceux choisis', async () => {
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId, openings: 2 });
    const a1 = await applicationAt(job, 'screening', { firstName: 'Alice' });
    const a2 = await applicationAt(job, 'interview_hr', { firstName: 'Bruno' });
    const a3 = await applicationAt(job, 'new', { firstName: 'Chloé' });
    const preview = (await recruiter.agent.get(`/v1/jobs/${job.id}/closure`).expect(200)).body;
    expect(preview).toMatchObject({ openings: 2, hired: 0, blockingOffers: 0 });
    expect(preview.active.map((a: { applicationId: string }) => a.applicationId).sort()).toEqual([a1, a2, a3].sort());
    expect(preview.defaultTemplateId).toBeTruthy();

    const base = { expectedVersion: preview.version, reasonCode: 'filled' as const, confirm: true };
    const partial = await recruiter.agent
      .post(`/v1/jobs/${job.id}/close`, { ...base, decisions: [{ applicationId: a1, action: 'keep' }] })
      .expect(422);
    expect(partial.body.error.code).toBe('DECISIONS_REQUIRED');
    expect(partial.body.error.meta.missing.sort()).toEqual([a2, a3].sort());
    await recruiter.agent.post(`/v1/jobs/${job.id}/close`, { ...base, confirm: false, decisions: [] }).expect(422);

    const before = ctx.mailer.sent.length;
    const res = (
      await recruiter.agent
        .post(`/v1/jobs/${job.id}/close`, {
          ...base,
          decisions: [
            { applicationId: a1, action: 'reject', reason: 'position_filled', templateId: preview.defaultTemplateId },
            { applicationId: a2, action: 'reject', reason: 'position_filled', templateId: null },
            { applicationId: a3, action: 'keep' },
          ],
        })
        .expect(200)
    ).body;
    expect(res.result).toMatchObject({ rejected: 2, kept: 1, emailsQueued: 1 });
    expect(res.job).toMatchObject({ status: 'closed', closeReasonCode: 'filled' });
    await ctx.flushOutbox();
    expect(ctx.mailer.sent.slice(before).filter((m) => m.type === 'email.candidate_message.resolved')).toHaveLength(1);
    expect((await appStatus(a1)).status).toBe('rejected');
    expect((await appStatus(a2)).status).toBe('rejected');
    expect((await appStatus(a3)).status).toBe('active');
    expect(await auditActions(ctx, ws.tenantId)).toContain('job.closed');
  });

  it('bloque la clôture tant qu’une proposition est en cours', async () => {
    const { job, applicationId } = await setup();
    const offer = (await recruiter.agent.post(`/v1/applications/${applicationId}/offers`, terms()).expect(201)).body;
    const preview = (await recruiter.agent.get(`/v1/jobs/${job.id}/closure`).expect(200)).body;
    expect(preview.blockingOffers).toBe(1);
    expect(preview.active[0].openOffer).toMatchObject({ id: offer.id, status: 'draft' });
    const res = await recruiter.agent
      .post(`/v1/jobs/${job.id}/close`, { expectedVersion: preview.version, reasonCode: 'cancelled', confirm: true, decisions: [{ applicationId, action: 'keep' }] })
      .expect(409);
    expect(res.body.error.code).toBe('OFFERS_IN_PROGRESS');
  });

  it('une offre clôturée refuse les candidatures ; réouverture contrôlée en « Suspendue »', async () => {
    const job = await createPublishedJob(ws);
    const closed = (await recruiter.agent.post(`/v1/jobs/${job.id}/close`, { expectedVersion: job.version, reasonCode: 'postponed', decisions: [], confirm: true }).expect(200)).body.job;
    const late = await ctx
      .agent()
      .upload(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}/applications`, { firstName: 'Tardif', lastName: 'Dupont', email: email() }, { name: 'cv.pdf', content: Buffer.from('%PDF-1.4\n%%EOF\n') })
      .expect(409);
    expect(late.body.error.code).toBe('JOB_NOT_ACCEPTING');
    await recruiter.agent.post(`/v1/jobs/${job.id}/reopen`, { expectedVersion: closed.version, reason: '' }).expect(422);
    const reopened = (await recruiter.agent.post(`/v1/jobs/${job.id}/reopen`, { expectedVersion: closed.version, reason: 'Budget confirmé pour un second poste' }).expect(200)).body;
    expect(reopened).toMatchObject({ status: 'paused', closedAt: null, closeReasonCode: null });
    await recruiter.agent.post(`/v1/jobs/${job.id}/reopen`, { expectedVersion: reopened.version, reason: 'Encore' }).expect(409);
    expect(await auditActions(ctx, ws.tenantId)).toContain('job.closure_reverted');
  });

  it('droits : HM et Interviewer 403 ; autre tenant 404', async () => {
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
    await hm.agent.get(`/v1/jobs/${job.id}/closure`).expect(403);
    await hm.agent.post(`/v1/jobs/${job.id}/close`, { expectedVersion: job.version, reasonCode: 'other', decisions: [], confirm: true }).expect(403);
    await interviewer.agent.post(`/v1/jobs/${job.id}/reopen`, { expectedVersion: job.version, reason: 'Réouverture' }).expect(403);
    await other.agent.get(`/v1/jobs/${job.id}/closure`).expect(404);
    await other.agent.post(`/v1/jobs/${job.id}/reopen`, { expectedVersion: job.version, reason: 'Réouverture' }).expect(404);
  });
});

describe('Effacement RGPD des propositions', () => {
  it('l’anonymisation supprime conditions, historique et documents de proposition', async () => {
    const { applicationId } = await setup();
    const offer = await sentOffer(applicationId);
    const app = await appStatus(applicationId);
    const { rows: keys } = await ctx.owner.query<{ document_key: string }>('SELECT document_key FROM offer_versions WHERE offer_id = $1', [offer.id]);
    expect(keys).toHaveLength(1);
    const db = ctx.app.get(DbService);
    await db.withTenant(ws.tenantId, (tx) => ctx.app.get(AnonymizationService).anonymize(tx, { tenantId: ws.tenantId, candidateId: app.candidate.id, actorId: null, reason: 'test' }));
    await ctx.flushOutbox();
    const { rowCount } = await ctx.owner.query('SELECT 1 FROM offers WHERE id = $1', [offer.id]);
    expect(rowCount).toBe(0);
    const left = await ctx.owner.query('SELECT 1 FROM offer_versions WHERE offer_id = $1 UNION ALL SELECT 1 FROM offer_events WHERE offer_id = $1', [offer.id]);
    expect(left.rowCount).toBe(0);
  });
});
