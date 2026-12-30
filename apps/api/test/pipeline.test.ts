import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  createCandidate,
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

async function setup() {
  const job = await createPublishedJob(ws);
  const stage = (key: string) => job.stages.find((s) => s.key === key)!.id;
  const c = await createCandidate(ws, { jobId: job.id });
  const app = c.applications[0]!;
  return { job, stage, candidateId: c.id, applicationId: app.id, version: app.version };
}

const move = (applicationId: string, body: Record<string, unknown>) =>
  ws.agent.post(`/v1/applications/${applicationId}/stage-transitions`, body);

describe('US-05.1 — Kanban et liste', () => {
  it('chaque candidature apparaît une seule fois, dans la colonne de son étape', async () => {
    const { job, stage, applicationId } = await setup();
    await createCandidate(ws, { jobId: job.id });
    await move(applicationId, { toStageId: stage('screening'), expectedVersion: 0 }).expect(200);

    const pipeline = (await ws.agent.get(`/v1/jobs/${job.id}/pipeline`).expect(200)).body;
    const byKey = Object.fromEntries(pipeline.columns.map((c: { stage: { key: string } }) => [c.stage.key, c]));
    expect(byKey.new.count).toBe(1);
    expect(byKey.screening.count).toBe(1);
    expect(byKey.screening.cards[0].id).toBe(applicationId);
    const allIds = pipeline.columns.flatMap((c: { cards: { id: string }[] }) => c.cards.map((x) => x.id));
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('pagine une colonne sans bloquer les autres', async () => {
    const job = await createPublishedJob(ws);
    for (let i = 0; i < 3; i++) await createCandidate(ws, { jobId: job.id });
    const newStage = job.stages.find((s) => s.key === 'new')!.id;
    const p1 = (await ws.agent.get(`/v1/jobs/${job.id}/applications?stageIds=${newStage}&limit=2`).expect(200)).body;
    expect(p1.items).toHaveLength(2);
    const p2 = (await ws.agent.get(`/v1/jobs/${job.id}/applications?stageIds=${newStage}&limit=2&cursor=${p1.nextCursor}`)).body;
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
  });

  it('filtre le pipeline par recherche', async () => {
    const job = await createPublishedJob(ws);
    await createCandidate(ws, { jobId: job.id, firstName: 'Anouk' });
    await createCandidate(ws, { jobId: job.id, firstName: 'Bastien' });
    const pipeline = (await ws.agent.get(`/v1/jobs/${job.id}/pipeline?q=anouk`).expect(200)).body;
    expect(pipeline.columns[0].count).toBe(1);
    expect(pipeline.columns[0].cards[0].candidateName).toMatch(/^Anouk/);
  });
});

describe('Compteurs', () => {
  it('compte les candidatures en cours par offre et par candidat', async () => {
    const job = await createPublishedJob(ws);
    const a = await createCandidate(ws, { jobId: job.id });
    await createCandidate(ws, { jobId: job.id });
    const other = await createPublishedJob(ws);
    await ws.agent.post(`/v1/candidates/${a.id}/applications`, { jobId: other.id, sourceId: (await ws.agent.get('/v1/sources')).body[0].id }).expect(201);

    const jobs = (await ws.agent.get('/v1/jobs').expect(200)).body as { id: string; activeApplications: number }[];
    expect(jobs.find((j) => j.id === job.id)!.activeApplications).toBe(2);
    expect(jobs.find((j) => j.id === other.id)!.activeApplications).toBe(1);

    const search = (await ws.agent.get('/v1/candidates?limit=100')).body.items as { id: string; applicationsCount: number }[];
    expect(search.find((c) => c.id === a.id)!.applicationsCount).toBe(2);
  });
});

describe('US-05.2 — Déplacer une candidature', () => {
  it('enregistre acteur, date et étape précédente ; incrémente la version', async () => {
    const { stage, applicationId } = await setup();
    const res = await move(applicationId, { toStageId: stage('screening'), expectedVersion: 0, comment: 'Profil pertinent' }).expect(200);
    expect(res.body).toMatchObject({ stageId: stage('screening'), version: 1, status: 'active' });

    const { rows } = await ctx.owner.query(
      'SELECT from_stage_id, to_stage_id, actor_id, comment FROM application_stage_history WHERE application_id = $1 ORDER BY changed_at',
      [applicationId],
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ from_stage_id: stage('new'), to_stage_id: stage('screening'), actor_id: ws.userId, comment: 'Profil pertinent' });
  });

  it('est idempotent pour la même étape', async () => {
    const { stage, applicationId } = await setup();
    await move(applicationId, { toStageId: stage('new'), expectedVersion: 0 }).expect(200);
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM application_stage_history WHERE application_id = $1', [
      applicationId,
    ]);
    expect(rows[0].n).toBe(1);
  });

  it('refuse une version obsolète (verrou optimiste)', async () => {
    const { stage, applicationId } = await setup();
    await move(applicationId, { toStageId: stage('screening'), expectedVersion: 0 }).expect(200);
    const res = await move(applicationId, { toStageId: stage('interview_hr'), expectedVersion: 0 }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'VERSION_CONFLICT', meta: { version: 1, stageId: stage('screening') } });
  });

  it('exige un motif standardisé pour Refusée et Retirée', async () => {
    const { stage, applicationId } = await setup();
    const missing = await move(applicationId, { toStageId: stage('rejected'), expectedVersion: 0 }).expect(422);
    expect(missing.body.error.code).toBe('REASON_REQUIRED');
    await move(applicationId, { toStageId: stage('rejected'), expectedVersion: 0, reason: 'accepted_other_offer' }).expect(422);
    const ok = await move(applicationId, { toStageId: stage('rejected'), expectedVersion: 0, reason: 'requirements_not_met' }).expect(200);
    expect(ok.body.status).toBe('rejected');

    const { rows } = await ctx.owner.query('SELECT closed_at, outcome_reason FROM applications WHERE id = $1', [applicationId]);
    expect(rows[0]).toMatchObject({ outcome_reason: 'requirements_not_met' });
    expect(rows[0].closed_at).not.toBeNull();
  });

  it('refuse « Embauché·e » sans passer par « Offre », avec la règle explicite', async () => {
    const { stage, applicationId } = await setup();
    const res = await move(applicationId, { toStageId: stage('hired'), expectedVersion: 0 }).expect(422);
    expect(res.body.error).toMatchObject({ code: 'TRANSITION_NOT_ALLOWED', message: expect.stringContaining('Offre') });
    await move(applicationId, { toStageId: stage('offer'), expectedVersion: 0 }).expect(200);
    const hired = await move(applicationId, { toStageId: stage('hired'), expectedVersion: 1 }).expect(200);
    expect(hired.body.status).toBe('hired');
  });

  it('une candidature clôturée peut être rouverte, mais pas déplacée vers une autre issue', async () => {
    const { stage, applicationId } = await setup();
    await move(applicationId, { toStageId: stage('withdrawn'), expectedVersion: 0, reason: 'no_response' }).expect(200);
    await move(applicationId, { toStageId: stage('rejected'), expectedVersion: 1, reason: 'other' }).expect(422);
    const reopened = await move(applicationId, { toStageId: stage('screening'), expectedVersion: 1 }).expect(200);
    expect(reopened.body.status).toBe('active');
  });

  it('refuse une étape d’une autre offre', async () => {
    const { applicationId } = await setup();
    const other = await createPublishedJob(ws);
    await move(applicationId, { toStageId: other.stages[1]!.id, expectedVersion: 0 }).expect(422);
  });

  it('le Hiring Manager consulte le pipeline de son offre mais ne déplace pas les candidatures', async () => {
    const hm = await addMember(ctx, ws, 'hiring_manager');
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
    const c = await createCandidate(ws, { jobId: job.id });
    await hm.agent.get(`/v1/jobs/${job.id}/pipeline`).expect(200);
    await hm.agent
      .post(`/v1/applications/${c.applications[0]!.id}/stage-transitions`, { toStageId: job.stages[1]!.id, expectedVersion: 0 })
      .expect(403);
  });
});

describe('Isolation inter-tenant — Lot 1', () => {
  it('un autre tenant ne peut ni lire ni modifier offres, candidats et candidatures', async () => {
    const { job, stage, candidateId, applicationId } = await setup();
    const other = await createWorkspace(ctx);
    await other.agent.get(`/v1/jobs/${job.id}`).expect(404);
    await other.agent.get(`/v1/jobs/${job.id}/pipeline`).expect(404);
    await other.agent.patch(`/v1/jobs/${job.id}`, { version: 1, title: 'Autre titre' }).expect(404);
    await other.agent.post(`/v1/jobs/${job.id}/close`, { expectedVersion: 0, reasonCode: 'other', decisions: [], confirm: true }).expect(404);
    await other.agent.get(`/v1/candidates/${candidateId}`).expect(404);
    await other.agent.patch(`/v1/candidates/${candidateId}`, { version: 0, firstName: 'X' }).expect(404);
    await other.agent.post(`/v1/candidates/${candidateId}/tags`, { label: 'x' }).expect(404);
    await other.agent
      .post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: stage('screening'), expectedVersion: 0 })
      .expect(404);
    const search = (await other.agent.get('/v1/candidates?limit=100')).body.items;
    expect(search.map((i: { id: string }) => i.id)).not.toContain(candidateId);
  });

  it('la RLS isole les nouvelles tables et l’historique est immuable', async () => {
    const { applicationId } = await setup();
    const client: pg.PoolClient = await ctx.appRole.connect();
    try {
      await client.query('BEGIN');
      for (const table of [
        'jobs',
        'job_stages',
        'sources',
        'candidates',
        'candidate_documents',
        'tags',
        'candidate_tags',
        'applications',
        'application_stage_history',
        'candidate_privacy_records',
        'idempotency_keys',
      ]) {
        const { rowCount } = await client.query(`SELECT 1 FROM ${table}`);
        expect(rowCount, table).toBe(0);
      }
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    await expect(
      ctx.owner.query(`UPDATE application_stage_history SET comment = 'falsifié' WHERE application_id = $1`, [applicationId]),
    ).rejects.toThrow(/append-only/);
  });
});
