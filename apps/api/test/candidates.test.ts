import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  createCandidate,
  createPublishedJob,
  createTestContext,
  createWorkspace,
  EICAR,
  PDF,
  sourceId,
  unique,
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

const applyPublic = (slug: string, jobSlug: string, fields: Record<string, string>, file = PDF, headers: Record<string, string> = {}) =>
  ctx
    .agent()
    .upload(
      `/v1/public/careers/${slug}/jobs/${jobSlug}/applications`,
      { firstName: 'Inès', lastName: 'Martin', ...fields },
      { name: 'cv.pdf', content: file },
      headers,
    );

describe('US-03.1 — Déposer une candidature depuis le site carrière', () => {
  it('crée profil, candidature, CV et trace RGPD ; envoie un accusé de réception', async () => {
    const job = await createPublishedJob(ws);
    const email = `${unique('ines')}@example.test`;
    await applyPublic(ws.slug, job.publicSlug, { email, poolConsent: 'true' }).expect(202);

    const pipeline = (await ws.agent.get(`/v1/jobs/${job.id}/pipeline`).expect(200)).body;
    const first = pipeline.columns[0];
    expect(first.stage.category).toBe('new');
    expect(first.count).toBe(1);
    expect(first.cards[0]).toMatchObject({ candidateName: 'Inès Martin', source: 'Page carrière', status: 'active' });

    const candidate = (await ws.agent.get(`/v1/candidates/${first.cards[0].candidateId}`).expect(200)).body;
    expect(candidate.email).toBe(email);
    expect(candidate.documents).toHaveLength(1);
    expect(candidate.documents[0]).toMatchObject({ filename: 'cv.pdf', mimeType: 'application/pdf', scanStatus: 'clean' });
    expect(candidate.privacy).toMatchObject({ status: 'informed', noticeVersion: expect.any(String), poolConsent: true });
    expect(candidate.timeline.some((e: { summary: string }) => e.summary.includes('via la page carrière'))).toBe(true);

    await ctx.flushOutbox();
    expect(ctx.mailer.sent.at(-1)).toMatchObject({ type: 'email.application_received', payload: { to: email } });
  });

  it('refuse un fichier au mauvais format, infecté ou absent — rien n’est enregistré', async () => {
    const job = await createPublishedJob(ws);
    const txt = await applyPublic(ws.slug, job.publicSlug, { email: 'a@example.test' }, Buffer.from('juste du texte')).expect(422);
    expect(txt.body.error.code).toBe('FILE_REJECTED');
    const virus = await applyPublic(ws.slug, job.publicSlug, { email: 'b@example.test' }, EICAR).expect(422);
    expect(virus.body.error.message).toContain('antivirus');
    await ctx
      .agent()
      .upload(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}/applications`, {
        firstName: 'A',
        lastName: 'B',
        email: 'c@example.test',
      })
      .expect(422);
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM applications WHERE job_id = $1', [job.id]);
    expect(rows[0].n).toBe(0);
  });

  it('ignore silencieusement un envoi qui remplit le champ piège', async () => {
    const job = await createPublishedJob(ws);
    const res = await applyPublic(ws.slug, job.publicSlug, { email: 'bot@example.test', website: 'http://spam' }).expect(202);
    expect(res.body).toEqual({ status: 'received' });
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM applications WHERE job_id = $1', [job.id]);
    expect(rows[0].n).toBe(0);
  });

  it('une double soumission (même clé d’idempotence) ne crée qu’une candidature', async () => {
    const job = await createPublishedJob(ws);
    const headers = { 'idempotency-key': unique('submit') };
    const email = `${unique('double')}@example.test`;
    await applyPublic(ws.slug, job.publicSlug, { email }, PDF, headers).expect(202);
    await applyPublic(ws.slug, job.publicSlug, { email }, PDF, headers).expect(202);
    const { rows } = await ctx.owner.query('SELECT count(*)::int AS n FROM applications WHERE job_id = $1', [job.id]);
    expect(rows[0].n).toBe(1);
  });

  it('relie une personne déjà connue sans écraser son profil ni dupliquer sa candidature', async () => {
    const job = await createPublishedJob(ws);
    const email = `${unique('known')}@example.test`;
    const existing = await createCandidate(ws, { email, firstName: 'Original', phone: '+33600000000' });

    await applyPublic(ws.slug, job.publicSlug, { email, firstName: 'Usurpé', phone: '+33611111111' }).expect(202);
    await applyPublic(ws.slug, job.publicSlug, { email }).expect(202);

    const c = (await ws.agent.get(`/v1/candidates/${existing.id}`).expect(200)).body;
    expect(c).toMatchObject({ firstName: 'Original', phone: '+33600000000' });
    expect(c.applications).toHaveLength(1);
  });

  it('refuse le dépôt sur une offre fermée, même si le formulaire était resté ouvert', async () => {
    const job = await createPublishedJob(ws);
    await ws.agent.post(`/v1/jobs/${job.id}/close`, { expectedVersion: job.version, reasonCode: 'cancelled', decisions: [], confirm: true }).expect(200);
    const res = await applyPublic(ws.slug, job.publicSlug, { email: 'late@example.test' }).expect(409);
    expect(res.body.error.code).toBe('JOB_NOT_ACCEPTING');
  });

  it('un slug d’offre ne fonctionne qu’avec le slug de son tenant', async () => {
    const job = await createPublishedJob(ws);
    const other = await createWorkspace(ctx);
    await ctx.agent().get(`/v1/public/careers/${other.slug}/jobs/${job.publicSlug}`).expect(404);
  });
});

describe('US-03.2 — Ajouter un candidat manuellement', () => {
  it('crée le profil, la candidature sur l’offre choisie et la trace d’information RGPD', async () => {
    const job = await createPublishedJob(ws);
    const c = (
      await ws.agent
        .upload(
          '/v1/candidates',
          {
            firstName: 'Léa',
            lastName: unique('Rousseau'),
            sourceId: await sourceId(ws, 'referral'),
            jobId: job.id,
            privacyInfoStatus: 'to_inform',
            headline: 'Product designer',
          },
          { name: 'Léa CV.pdf', content: PDF },
        )
        .expect(201)
    ).body;
    expect(c.email).toBeNull();
    expect(c.applications).toHaveLength(1);
    expect(c.applications[0]).toMatchObject({ source: 'Cooptation', stage: { category: 'new' } });
    expect(c.documents[0].filename).toBe('Léa CV.pdf');
    expect(c.privacy).toMatchObject({ status: 'to_inform', source: 'referral' });

    const { rows } = await ctx.owner.query('SELECT info_due_at FROM candidate_privacy_records WHERE candidate_id = $1', [c.id]);
    expect(rows[0].info_due_at).not.toBeNull();
  });

  it('exige la source et le statut d’information', async () => {
    const res = await ws.agent.upload('/v1/candidates', { firstName: 'A', lastName: 'B' }).expect(422);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['privacyInfoStatus', 'sourceId']);
  });

  it('signale un doublon d’email sans fusionner, et détecte les homonymes', async () => {
    const email = `${unique('dup')}@example.test`;
    const first = await createCandidate(ws, { email, firstName: 'Noé', lastName: 'Lefèvre' });
    const res = await ws.agent
      .upload('/v1/candidates', {
        firstName: 'Noé',
        lastName: 'Lefevre',
        email: email.toUpperCase(),
        sourceId: await sourceId(ws, 'manual'),
        privacyInfoStatus: 'informed',
      })
      .expect(409);
    expect(res.body.error).toMatchObject({ code: 'DUPLICATE_CANDIDATE', meta: { candidateId: first.id } });

    const byName = (await ws.agent.post('/v1/candidates/duplicates', { firstName: 'noe', lastName: 'LEFEVRE' }).expect(200)).body;
    expect(byName.map((d: { id: string }) => d.id)).toContain(first.id);
    expect(byName.find((d: { id: string }) => d.id === first.id).match).toBe('name');
  });
});

describe('US-04.1 — Rechercher et filtrer', () => {
  it('recherche sans tenir compte des accents ni de la casse', async () => {
    const lastName = unique('Hélène');
    const c = await createCandidate(ws, { firstName: 'Zoé', lastName });
    const res = (await ws.agent.get(`/v1/candidates?q=${encodeURIComponent('zoe ' + lastName.toLowerCase().replace('é', 'e'))}`)).body;
    expect(res.items.map((i: { id: string }) => i.id)).toContain(c.id);
  });

  it('échappe les caractères spéciaux de la recherche', async () => {
    const res = await ws.agent.get('/v1/candidates?q=%25%25').expect(200);
    expect(res.body.items).toEqual([]);
  });

  it('applique AND entre familles de filtres et OR dans une famille', async () => {
    const tagged = await createCandidate(ws);
    const both = await createCandidate(ws);
    const tagA = (await ws.agent.post(`/v1/candidates/${tagged.id}/tags`, { label: unique('Senior') }).expect(201)).body[0];
    const tagB = (await ws.agent.post(`/v1/candidates/${both.id}/tags`, { label: unique('Remote') }).expect(201)).body[0];
    const job = await createPublishedJob(ws);
    await ws.agent.post(`/v1/candidates/${both.id}/applications`, { jobId: job.id, sourceId: await sourceId(ws, 'manual') }).expect(201);

    const or = (await ws.agent.get(`/v1/candidates?tagIds=${tagA.id},${tagB.id}`)).body.items.map((i: { id: string }) => i.id);
    expect(or.sort()).toEqual([tagged.id, both.id].sort());
    const and = (await ws.agent.get(`/v1/candidates?tagIds=${tagA.id},${tagB.id}&jobIds=${job.id}`)).body.items.map(
      (i: { id: string }) => i.id,
    );
    expect(and).toEqual([both.id]);
  });

  it('pagine par curseur de façon stable', async () => {
    const other = await createWorkspace(ctx);
    for (let i = 0; i < 5; i++) await createCandidate(other);
    const p1 = (await other.agent.get('/v1/candidates?limit=2').expect(200)).body;
    const p2 = (await other.agent.get(`/v1/candidates?limit=2&cursor=${p1.nextCursor}`).expect(200)).body;
    const p3 = (await other.agent.get(`/v1/candidates?limit=2&cursor=${p2.nextCursor}`).expect(200)).body;
    const ids = [...p1.items, ...p2.items, ...p3.items].map((i: { id: string }) => i.id);
    expect(new Set(ids).size).toBe(5);
    expect(p3.nextCursor).toBeNull();
    await other.agent.get('/v1/candidates?cursor=invalide').expect(400);
  });

  it("un Hiring Manager ne trouve que les candidats de ses offres, sans coordonnées", async () => {
    const hm = await addMember(ctx, ws, 'hiring_manager');
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
    const visible = await createCandidate(ws, { email: `${unique('v')}@example.test`, phone: '+33612345678', jobId: job.id });
    const hidden = await createCandidate(ws, { lastName: unique('Caché') });

    const list = (await hm.agent.get('/v1/candidates?limit=100').expect(200)).body.items;
    expect(list.map((i: { id: string }) => i.id)).toEqual([visible.id]);
    expect(list[0]).not.toHaveProperty('email');

    const detail = (await hm.agent.get(`/v1/candidates/${visible.id}`).expect(200)).body;
    expect(detail).not.toHaveProperty('email');
    expect(detail).not.toHaveProperty('phone');
    expect(detail.privacy).toBeNull();
    expect(detail.canEdit).toBe(false);

    await hm.agent.get(`/v1/candidates/${hidden.id}`).expect(404);
    const search = (await hm.agent.get(`/v1/candidates?q=${encodeURIComponent('Caché')}`)).body.items;
    expect(search).toEqual([]);
    await hm.agent.patch(`/v1/candidates/${visible.id}`, { version: 0, headline: 'X' }).expect(403);
  });
});

describe('US-04.2 — Consulter et mettre à jour un profil', () => {
  it('signale un conflit de version au lieu d’écraser, et trace les champs modifiés', async () => {
    const c = await createCandidate(ws);
    await ws.agent.patch(`/v1/candidates/${c.id}`, { version: 0, headline: 'Data analyst', city: 'Nantes' }).expect(200);
    const conflict = await ws.agent.patch(`/v1/candidates/${c.id}`, { version: 0, headline: 'Autre' }).expect(409);
    expect(conflict.body.error.code).toBe('VERSION_CONFLICT');

    const detail = (await ws.agent.get(`/v1/candidates/${c.id}`)).body;
    expect(detail.headline).toBe('Data analyst');
    const update = detail.timeline.find((e: { type: string }) => e.type === 'candidate.updated');
    expect(update.summary).toContain('intitulé');
    expect(update.actor.id).toBe(ws.userId);

    const { rows } = await ctx.owner.query(
      `SELECT metadata FROM audit_events WHERE action = 'candidate.updated' AND resource_id = $1`,
      [c.id],
    );
    expect(rows[0].metadata).toEqual({ fields: ['headline', 'city'] });
  });

  it('valide email, téléphone et lien https', async () => {
    const c = await createCandidate(ws);
    const res = await ws.agent
      .patch(`/v1/candidates/${c.id}`, { version: 0, email: 'pas-un-email', phone: 'abc', linkedinUrl: 'http://linkedin.com/in/x' })
      .expect(422);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['email', 'linkedinUrl', 'phone']);
  });

  it('dédoublonne les étiquettes après normalisation', async () => {
    const c = await createCandidate(ws);
    const label = unique('Développement');
    await ws.agent.post(`/v1/candidates/${c.id}/tags`, { label }).expect(201);
    const tags = (await ws.agent.post(`/v1/candidates/${c.id}/tags`, { label: label.toUpperCase().replace('É', 'E') }).expect(201)).body;
    expect(tags).toHaveLength(1);
    const after = (await ws.agent.delete(`/v1/candidates/${c.id}/tags/${tags[0].id}`).expect(200)).body;
    expect(after).toEqual([]);
  });

  it('fusionne un doublon : candidatures, documents et tags rattachés ; doublon masqué', async () => {
    const jobA = await createPublishedJob(ws);
    const keep = await createCandidate(ws, { jobId: jobA.id, lastName: unique('Garde') });
    const jobB = await createPublishedJob(ws);
    const dup = await createCandidate(ws, { jobId: jobB.id, email: `${unique('dup')}@example.test`, lastName: unique('Doublon') });
    await ws.agent.upload(`/v1/candidates/${dup.id}/documents`, {}, { name: 'cv.pdf', content: PDF }).expect(201);

    const merged = (await ws.agent.post(`/v1/candidates/${keep.id}/merge`, { duplicateId: dup.id }).expect(200)).body;
    expect(merged.applications.map((a: { job: { id: string } }) => a.job.id).sort()).toEqual([jobA.id, jobB.id].sort());
    expect(merged.documents).toHaveLength(1);
    expect(merged.email).toMatch(/^dup-/); // champ vide complété depuis le doublon
    expect(merged.timeline.some((e: { type: string }) => e.type === 'candidate.merged')).toBe(true);

    await ws.agent.get(`/v1/candidates/${dup.id}`).expect(404);
    const { rows } = await ctx.owner.query('SELECT merged_into_id FROM candidates WHERE id = $1', [dup.id]);
    expect(rows[0].merged_into_id).toBe(keep.id);
  });

  it('refuse une fusion si les deux profils ont une candidature en cours sur la même offre', async () => {
    const job = await createPublishedJob(ws);
    const a = await createCandidate(ws, { jobId: job.id });
    const b = await createCandidate(ws, { jobId: job.id });
    const res = await ws.agent.post(`/v1/candidates/${a.id}/merge`, { duplicateId: b.id }).expect(409);
    expect(res.body.error.code).toBe('MERGE_CONFLICT');
  });

  it('télécharge un CV avec les en-têtes de sécurité ; refuse un CV d’un autre tenant', async () => {
    const c = await createCandidate(ws);
    const doc = (await ws.agent.upload(`/v1/candidates/${c.id}/documents`, {}, { name: 'cv.pdf', content: PDF }).expect(201)).body;
    const res = await ws.agent.get(`/v1/candidates/${c.id}/documents/${doc.id}/download`).buffer(true).expect(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(Buffer.from(res.body).equals(PDF)).toBe(true);

    const other = await createWorkspace(ctx);
    await other.agent.get(`/v1/candidates/${c.id}/documents/${doc.id}/download`).expect(404);
  });
});
