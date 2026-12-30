import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  auditActions,
  completeJob,
  createPublishedJob,
  createTestContext,
  createWorkspace,
  type TestContext,
  type Workspace,
} from './helpers';

let ctx: TestContext;
let ws: Workspace;
beforeAll(async () => {
  ctx = await createTestContext();
  ws = await createWorkspace(ctx);
});
afterAll(async () => {
  await ctx.close();
});

describe('US-02.1 — Créer et modifier une offre', () => {
  it('crée une offre au statut Brouillon avec un pipeline par défaut', async () => {
    const recruiter = await addMember(ctx, ws, 'recruiter');
    const res = await recruiter.agent
      .post('/v1/jobs', { title: 'Chargé·e de recrutement', employmentType: 'cdd', location: 'Paris' })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'draft', title: 'Chargé·e de recrutement', publicUrl: null, version: 0 });
    expect(res.body.owner.id).toBe(recruiter.userId);
    expect(res.body.stages.map((s: { category: string }) => s.category)).toEqual([
      'new',
      'screening',
      'interview',
      'interview',
      'offer',
      'hired',
      'rejected',
      'withdrawn',
    ]);
    expect(res.body.missingForPublish).toEqual(['description']);
    expect(await auditActions(ctx, ws.tenantId)).toContain('job.created');
  });

  it('valide titre, fourchette min ≤ max, devise et périodicité', async () => {
    const res = await ws.agent
      .post('/v1/jobs', { title: '', employmentType: 'cdi', salaryMin: 50000, salaryMax: 40000 })
      .expect(422);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['currency', 'salaryMax', 'salaryPeriod', 'title']);
  });

  it('persiste les modifications, incrémente la version et refuse une version obsolète', async () => {
    const job = (await ws.agent.post('/v1/jobs', completeJob).expect(201)).body;
    const updated = await ws.agent
      .patch(`/v1/jobs/${job.id}`, { version: job.version, description: 'Nouvelle description' })
      .expect(200);
    expect(updated.body).toMatchObject({ description: 'Nouvelle description', version: 1 });
    expect(Date.parse(updated.body.updatedAt)).toBeGreaterThanOrEqual(Date.parse(job.updatedAt));

    const stale = await ws.agent.patch(`/v1/jobs/${job.id}`, { version: 0, title: 'Écrasement' }).expect(409);
    expect(stale.body.error).toMatchObject({ code: 'VERSION_CONFLICT', meta: { version: 1 } });
  });

  it('refuse une fourchette incohérente à la modification, en tenant compte des valeurs existantes', async () => {
    const job = (await ws.agent.post('/v1/jobs', completeJob).expect(201)).body;
    const res = await ws.agent.patch(`/v1/jobs/${job.id}`, { version: 0, salaryMin: 90000 }).expect(422);
    expect(res.body.error.fields.salaryMax).toBeDefined();
  });

  it('stocke la description comme texte brut, sans l’interpréter', async () => {
    const job = (await ws.agent.post('/v1/jobs', { ...completeJob, description: '<script>alert(1)</script>' }).expect(201))
      .body;
    expect(job.description).toBe('<script>alert(1)</script>');
  });
});

describe('US-02.2 — Publier une offre sur la page carrière', () => {
  it('refuse de publier une offre incomplète en listant les champs manquants', async () => {
    const job = (await ws.agent.post('/v1/jobs', { title: 'Incomplète', employmentType: 'cdi' }).expect(201)).body;
    const res = await ws.agent.post(`/v1/jobs/${job.id}/publish`).expect(422);
    expect(res.body.error.code).toBe('INCOMPLETE_JOB');
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['description', 'location']);
  });

  it('publie : statut Ouverte, URL publique non devinable, visible sur la page carrière', async () => {
    const job = await createPublishedJob(ws);
    expect(job).toMatchObject({ status: 'open' });
    expect(job.publicSlug).toMatch(/^developpeur-se-backend-[0-9a-f]{8}$/);
    expect(job.publicUrl).toBe(`http://localhost:3000/careers/${ws.slug}/${job.publicSlug}`);

    const page = await ctx.agent().get(`/v1/public/careers/${ws.slug}`).expect(200);
    expect(page.body.jobs.map((j: { slug: string }) => j.slug)).toContain(job.publicSlug);

    const pub = await ctx.agent().get(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}`).expect(200);
    expect(pub.body).toMatchObject({ title: completeJob.title, acceptingApplications: true, salaryMin: 45000 });
    expect(pub.body.privacyNotice.text).toContain('Aucune décision n’est prise de façon automatisée');
    // Aucune donnée interne exposée publiquement.
    expect(pub.body).not.toHaveProperty('id');
    expect(pub.body).not.toHaveProperty('owner');
  });

  it('la publication est idempotente', async () => {
    const job = await createPublishedJob(ws);
    const again = await ws.agent.post(`/v1/jobs/${job.id}/publish`).expect(200);
    expect(again.body.publicSlug).toBe(job.publicSlug);
  });

  it('une offre suspendue ou clôturée reste lisible mais n’accepte plus de candidatures', async () => {
    const job = await createPublishedJob(ws);
    await ws.agent.post(`/v1/jobs/${job.id}/pause`).expect(200);
    const paused = await ctx.agent().get(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}`).expect(200);
    expect(paused.body.acceptingApplications).toBe(false);
    const page = await ctx.agent().get(`/v1/public/careers/${ws.slug}`).expect(200);
    expect(page.body.jobs.map((j: { slug: string }) => j.slug)).not.toContain(job.publicSlug);

    // Réouverture puis clôture (motif obligatoire).
    const reopened = (await ws.agent.post(`/v1/jobs/${job.id}/publish`).expect(200)).body;
    await ws.agent.post(`/v1/jobs/${job.id}/close`, {}).expect(422);
    const closed = (
      await ws.agent
        .post(`/v1/jobs/${job.id}/close`, { expectedVersion: reopened.version, reasonCode: 'filled', comment: 'Poste pourvu en interne', decisions: [], confirm: true })
        .expect(200)
    ).body.job;
    expect(closed).toMatchObject({ status: 'closed', closeReason: 'Poste pourvu — Poste pourvu en interne', closeReasonCode: 'filled' });
    await ws.agent.post(`/v1/jobs/${job.id}/publish`).expect(409);
    await ws.agent.patch(`/v1/jobs/${job.id}`, { version: closed.version, title: 'Autre titre' }).expect(409);

    expect(await auditActions(ctx, ws.tenantId)).toEqual(
      expect.arrayContaining(['job.published', 'job.paused', 'job.reopened', 'job.closed']),
    );
  });

  it("un brouillon n'existe pas pour le public", async () => {
    const draft = (await ws.agent.post('/v1/jobs', completeJob).expect(201)).body;
    await ctx.owner.query(`UPDATE jobs SET public_slug = 'brouillon-test' WHERE id = $1`, [draft.id]);
    await ctx.agent().get(`/v1/public/careers/${ws.slug}/jobs/brouillon-test`).expect(404);
  });
});

describe('Scopes et permissions sur les offres', () => {
  it('un Hiring Manager ne voit que ses offres et ne peut ni publier ni réassigner', async () => {
    const hm = await addMember(ctx, ws, 'hiring_manager');
    const mine = (await ws.agent.post('/v1/jobs', { ...completeJob, hiringManagerId: hm.userId }).expect(201)).body;
    const other = (await ws.agent.post('/v1/jobs', completeJob).expect(201)).body;

    const list = (await hm.agent.get('/v1/jobs').expect(200)).body as { id: string }[];
    expect(list.map((j) => j.id)).toEqual([mine.id]);
    await hm.agent.get(`/v1/jobs/${other.id}`).expect(404);
    await hm.agent.get(`/v1/jobs/${other.id}/pipeline`).expect(404);

    await hm.agent.patch(`/v1/jobs/${mine.id}`, { version: 0, description: 'Précisions du manager' }).expect(200);
    await hm.agent.patch(`/v1/jobs/${mine.id}`, { version: 1, hiringManagerId: ws.userId }).expect(403);
    await hm.agent.post(`/v1/jobs/${mine.id}/publish`).expect(403);
    await hm.agent.post('/v1/jobs', completeJob).expect(403);
  });

  it('un Interviewer n’a pas accès aux offres (scope entretiens, Lot 2)', async () => {
    const interviewer = await addMember(ctx, ws, 'interviewer');
    await interviewer.agent.get('/v1/jobs').expect(403);
  });

  it('le Hiring Manager assigné doit être un membre actif', async () => {
    const res = await ws.agent
      .post('/v1/jobs', { ...completeJob, hiringManagerId: '01900000-0000-7000-8000-000000000000' })
      .expect(422);
    expect(res.body.error.fields.hiringManagerId).toBeDefined();
  });
});
