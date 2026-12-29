import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AutomationsService } from '../src/governance/automations.service';
import { RemindersService } from '../src/governance/reminders.service';
import {
  addMember,
  auditActions,
  createCandidate,
  createPublishedJob,
  createTestContext,
  createWorkspace,
  interviewInput,
  parisDate,
  type TestContext,
  type Workspace,
} from './helpers';

let ctx: TestContext;
let ws: Workspace;
let other: Workspace;
let recruiter: Awaited<ReturnType<typeof addMember>>;
let hm: Awaited<ReturnType<typeof addMember>>;
let interviewer: Awaited<ReturnType<typeof addMember>>;

beforeAll(async () => {
  ctx = await createTestContext();
  ws = await createWorkspace(ctx);
  other = await createWorkspace(ctx);
  recruiter = await addMember(ctx, ws, 'recruiter');
  hm = await addMember(ctx, ws, 'hiring_manager');
  interviewer = await addMember(ctx, ws, 'interviewer');
});
afterAll(async () => {
  await ctx.close();
});

const email = () => `${Math.random().toString(36).slice(2)}@candidat.test`;
const today = parisDate(0);
const range = `from=${parisDate(-30)}&to=${today}`;

async function setup(overrides: Record<string, unknown> = {}, fields: Record<string, string> = {}) {
  const job = await createPublishedJob(ws, { hiringManagerId: hm.userId, ...overrides });
  const c = await createCandidate(ws, { jobId: job.id, email: email(), ...fields });
  const stage = (key: string) => job.stages.find((s) => s.key === key)!.id;
  return { job, stage, candidateId: c.id, applicationId: c.applications[0]!.id };
}

async function reject(applicationId: string, rejectedStage: string) {
  const app = (await ws.agent.get(`/v1/applications/${applicationId}`).expect(200)).body;
  await ws.agent.post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: rejectedStage, expectedVersion: app.version, reason: 'other' }).expect(200);
}

describe('US-09.1 — Dashboard', () => {
  it('calcule volumes, funnel et sources sur le périmètre filtré', async () => {
    const { job, stage, applicationId } = await setup({ department: 'Analytics' });
    for (let i = 0; i < 5; i++) await createCandidate(ws, { jobId: job.id, email: email() });
    await ws.agent.post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: stage('screening'), expectedVersion: 0 }).expect(200);

    const res = await recruiter.agent.get(`/v1/analytics/dashboard?${range}&jobId=${job.id}`).expect(200);
    expect(res.body.newApplications).toBe(6);
    expect(res.body.activeJobs).toBe(1);
    expect(res.body.funnel[0].reached).toBe(6);
    expect(res.body.funnel[1]).toMatchObject({ reached: 1 });
    expect(res.body.funnel[0].conversionToNext).toBeCloseTo(1 / 6, 2);
    // Moins de 5 candidatures à l'étape : taux non affiché.
    expect(res.body.funnel[1]).toMatchObject({ conversionToNext: null, insufficient: true });
    expect(res.body.sources[0]).toMatchObject({ label: 'Ajout manuel', applications: 6 });
    expect(res.body.timeToHire.insufficient).toBe(true);
    expect(res.body.definitionsVersion).toBeTruthy();

    const byDept = await recruiter.agent.get(`/v1/analytics/dashboard?${range}&department=Analytics`).expect(200);
    expect(byDept.body.newApplications).toBe(6);
  });

  it('respecte le scope du Hiring Manager et refuse l’Interviewer', async () => {
    const mine = await setup();
    const notMine = await createPublishedJob(ws);
    await createCandidate(ws, { jobId: notMine.id, email: email() });
    const res = await hm.agent.get(`/v1/analytics/dashboard?${range}`).expect(200);
    const ids = res.body.options.jobs.map((j: { id: string }) => j.id);
    expect(ids).toContain(mine.job.id);
    expect(ids).not.toContain(notMine.id);
    const filtered = await hm.agent.get(`/v1/analytics/dashboard?${range}&jobId=${notMine.id}`).expect(200);
    expect(filtered.body.newApplications).toBe(0);
    await interviewer.agent.get(`/v1/analytics/dashboard?${range}`).expect(403);
  });

  it('valide la période et isole les tenants', async () => {
    await ws.agent.get(`/v1/analytics/dashboard?from=${today}&to=${parisDate(-5)}`).expect(422);
    const { job } = await setup();
    const res = await other.agent.get(`/v1/analytics/dashboard?${range}&jobId=${job.id}`).expect(200);
    expect(res.body.newApplications).toBe(0);
    expect(res.body.options.jobs).toEqual([]);
  });
});

describe('US-09.2 — Export CSV', () => {
  it('produit un CSV neutralisé, sans coordonnées par défaut, téléchargeable par son seul demandeur', async () => {
    const { job } = await setup({}, { firstName: '=HYPERLINK("http://x")' });
    const created = (await recruiter.agent.post('/v1/exports', { jobId: job.id, includeContact: false }).expect(201)).body;
    expect(created).toMatchObject({ status: 'ready', rowCount: 1 });

    const file = await recruiter.agent.get(`/v1/exports/${created.id}/download`).expect(200);
    expect(file.headers['content-type']).toContain('text/csv');
    const text = file.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain(`"'=HYPERLINK(""http://x"")`);
    expect(text).not.toContain('@candidat.test');
    expect(text.split('\r\n')[0]).not.toContain('Email');

    // Un autre membre, même Admin, ne peut pas le télécharger.
    await ws.agent.get(`/v1/exports/${created.id}/download`).expect(404);
    await other.agent.get(`/v1/exports/${created.id}/download`).expect(404);
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['export.generated', 'export.downloaded']));

    const withContact = (await recruiter.agent.post('/v1/exports', { jobId: job.id, includeContact: true }).expect(201)).body;
    const full = await recruiter.agent.get(`/v1/exports/${withContact.id}/download`).expect(200);
    expect(full.text).toContain('@candidat.test');
  });

  it('expire au bout du délai et est refusé aux rôles sans permission', async () => {
    const { job } = await setup();
    const created = (await recruiter.agent.post('/v1/exports', { jobId: job.id, includeContact: false }).expect(201)).body;
    await ctx.owner.query(`UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, [created.id]);
    const res = await recruiter.agent.get(`/v1/exports/${created.id}/download`).expect(410);
    expect(res.body.error.code).toBe('EXPORT_EXPIRED');
    await hm.agent.post('/v1/exports', { includeContact: false }).expect(403);
    await interviewer.agent.get('/v1/exports').expect(403);
  });
});

describe('US-10.1 — Automatisations', () => {
  const notifyHm = (jobId: string) => ({
    name: 'Prévenir le manager',
    trigger: 'application.created',
    conditions: { jobId, stageCategory: null, sourceKey: null },
    action: { type: 'notify', recipients: 'hiring_manager' },
    delayMinutes: 0,
  });

  it('une règle active notifie le Hiring Manager, une seule fois par événement', async () => {
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
    const rule = (await recruiter.agent.post('/v1/automations/rules', notifyHm(job.id)).expect(201)).body;
    expect(rule.status).toBe('draft');
    await recruiter.agent.post(`/v1/automations/rules/${rule.id}/activate`).expect(201);

    await createCandidate(ws, { jobId: job.id, email: email(), firstName: 'Alix' });
    await ctx.flushOutbox();
    await ctx.flushOutbox();
    const notes = (await hm.agent.get('/v1/notifications').expect(200)).body;
    const mine = notes.items.filter((n: { title: string }) => n.title.includes('Alix'));
    expect(mine).toHaveLength(1);
    expect(mine[0].link).toMatch(/^\/app\/applications\//);

    const runs = (await recruiter.agent.get(`/v1/automations/rules/${rule.id}/runs`).expect(200)).body;
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe('executed');
    const list = (await recruiter.agent.get('/v1/automations/rules').expect(200)).body;
    expect(list.find((r: { id: string }) => r.id === rule.id).stats.executed).toBe(1);
  });

  it('une exécution différée est ignorée si la règle a été désactivée entre-temps', async () => {
    const job = await createPublishedJob(ws, { hiringManagerId: hm.userId });
    const rule = (await recruiter.agent.post('/v1/automations/rules', { ...notifyHm(job.id), delayMinutes: 60 }).expect(201)).body;
    await recruiter.agent.post(`/v1/automations/rules/${rule.id}/activate`).expect(201);
    await createCandidate(ws, { jobId: job.id, email: email() });
    await ctx.flushOutbox();
    const [run] = (await recruiter.agent.get(`/v1/automations/rules/${rule.id}/runs`).expect(200)).body;
    expect(run.status).toBe('scheduled');

    await recruiter.agent.post(`/v1/automations/rules/${rule.id}/deactivate`).expect(201);
    await ctx.app.get(AutomationsService).execute(ws.tenantId, run.id);
    const [after] = (await recruiter.agent.get(`/v1/automations/rules/${rule.id}/runs`).expect(200)).body;
    expect(after).toMatchObject({ status: 'skipped' });
    expect(after.detail).toMatch(/désactivée/);
  });

  it('refuse un email automatique de refus et les règles incohérentes', async () => {
    const templates = (await recruiter.agent.get('/v1/email-templates').expect(200)).body as { id: string }[];
    const rule = (
      await recruiter.agent
        .post('/v1/automations/rules', {
          name: 'Refus auto',
          trigger: 'application.stage_entered',
          conditions: { jobId: null, stageCategory: 'rejected', sourceKey: null },
          action: { type: 'send_email', templateId: templates[0]!.id },
          delayMinutes: 0,
        })
        .expect(201)
    ).body;
    const res = await recruiter.agent.post(`/v1/automations/rules/${rule.id}/activate`).expect(422);
    expect(res.body.error.code).toBe('RULE_INVALID');

    const noStage = (await recruiter.agent.post('/v1/automations/rules', { ...notifyHm(rule.id), trigger: 'application.stage_entered', conditions: {} }).expect(201)).body;
    await recruiter.agent.post(`/v1/automations/rules/${noStage.id}/activate`).expect(422);
  });

  it('ajoute une étiquette à l’entrée dans une étape et versionne les modifications', async () => {
    const { stage, applicationId, candidateId } = await setup();
    const rule = (
      await recruiter.agent
        .post('/v1/automations/rules', {
          name: 'Étiqueter les entretiens',
          trigger: 'application.stage_entered',
          conditions: { stageCategory: 'interview' },
          action: { type: 'add_tag', tagLabel: 'En entretien' },
          delayMinutes: 0,
        })
        .expect(201)
    ).body;
    await recruiter.agent.patch(`/v1/automations/rules/${rule.id}`, { ...rule, version: 0 }).expect(409);
    const updated = (
      await recruiter.agent
        .patch(`/v1/automations/rules/${rule.id}`, { name: 'Étiqueter', trigger: rule.trigger, conditions: rule.conditions, action: rule.action, delayMinutes: 0, version: rule.version })
        .expect(200)
    ).body;
    expect(updated.version).toBe(rule.version + 1);
    await recruiter.agent.post(`/v1/automations/rules/${rule.id}/activate`).expect(201);

    await ws.agent.post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: stage('interview_hr'), expectedVersion: 0 }).expect(200);
    await ctx.flushOutbox();
    await ctx.flushOutbox();
    const candidate = (await recruiter.agent.get(`/v1/candidates/${candidateId}`).expect(200)).body;
    expect(candidate.tags.map((t: { label: string }) => t.label)).toContain('En entretien');
  });

  it('réservé à Admin et Recruteur, isolé par tenant', async () => {
    const job = await createPublishedJob(ws);
    const rule = (await recruiter.agent.post('/v1/automations/rules', notifyHm(job.id)).expect(201)).body;
    await hm.agent.get('/v1/automations/rules').expect(403);
    await interviewer.agent.post('/v1/automations/rules', notifyHm(job.id)).expect(403);
    await other.agent.post(`/v1/automations/rules/${rule.id}/activate`).expect(404);
    await other.agent.get(`/v1/automations/rules/${rule.id}/runs`).expect(404);
  });
});

describe('US-10.2 — Rappels d’évaluation', () => {
  it('relance l’évaluateur et le recruteur responsable, sans spam, jusqu’à la soumission', async () => {
    await ws.agent.put('/v1/automations/reminders', { enabled: true, delayHours: 24, businessDaysOnly: false, intervalHours: 24, maxReminders: 2, sendEmail: true }).expect(200);
    const { applicationId } = await setup();
    const interview = (
      await recruiter.agent.post(`/v1/applications/${applicationId}/interviews`, interviewInput([interviewer.userId], { date: parisDate(-2), time: '10:00' })).expect(201)
    ).body;
    const reminders = ctx.app.get(RemindersService);
    const sentBefore = ctx.mailer.sent.length;

    await reminders.run(new Date());
    await reminders.run(new Date()); // même passage : aucun doublon
    await ctx.flushOutbox();
    const mine = (await interviewer.agent.get('/v1/notifications').expect(200)).body;
    expect(mine.items.filter((n: { link: string }) => n.link === `/app/interviews/${interview.id}`)).toHaveLength(1);
    expect(ctx.mailer.sent.slice(sentBefore).filter((m) => m.type === 'email.scorecard_reminder')).toHaveLength(1);

    // Deuxième rappel une fois l'intervalle écoulé, puis plus rien (maximum atteint).
    await reminders.run(new Date(Date.now() + 25 * 3_600_000));
    await reminders.run(new Date(Date.now() + 50 * 3_600_000));
    const after = (await interviewer.agent.get('/v1/notifications').expect(200)).body;
    expect(after.items.filter((n: { link: string }) => n.link === `/app/interviews/${interview.id}`)).toHaveLength(2);
    // Le recruteur responsable (owner de l'offre = Admin) est aussi prévenu.
    const owner = (await ws.agent.get('/v1/notifications').expect(200)).body;
    expect(owner.items.some((n: { link: string }) => n.link === `/app/interviews/${interview.id}`)).toBe(true);
  });

  it('paramètres réservés aux gestionnaires d’automatisations', async () => {
    await hm.agent.get('/v1/automations/reminders').expect(403);
    await interviewer.agent.put('/v1/automations/reminders', {}).expect(403);
  });
});

describe('Notifications', () => {
  it('chacun ne voit et ne lit que les siennes', async () => {
    const list = (await ws.agent.get('/v1/notifications').expect(200)).body;
    expect(list.items.length).toBeGreaterThan(0);
    const id = list.items[0].id;
    await interviewer.agent.post(`/v1/notifications/${id}/read`).expect(404);
    await other.agent.post(`/v1/notifications/${id}/read`).expect(404);
    await ws.agent.post(`/v1/notifications/${id}/read`).expect(204);
    await ws.agent.post('/v1/notifications/read-all').expect(204);
    expect((await ws.agent.get('/v1/notifications').expect(200)).body.unread).toBe(0);
  });
});

describe('US-11.1 — Information des candidats', () => {
  it('publie une notice versionnée, utilisée par la page carrière', async () => {
    const body = 'Notice personnalisée. '.repeat(12);
    await recruiter.agent.post('/v1/privacy/notice', { body }).expect(403);
    await ws.agent.post('/v1/privacy/notice', { body: 'trop court' }).expect(422);
    const v1 = (await ws.agent.post('/v1/privacy/notice', { body }).expect(201)).body;
    expect(v1).toMatchObject({ version: 1, reference: 'v1', isDefault: false });
    const v2 = (await ws.agent.post('/v1/privacy/notice', { body: `${body} Mise à jour.` }).expect(201)).body;
    expect(v2.version).toBe(2);
    const notice = (await recruiter.agent.get('/v1/privacy/notice').expect(200)).body;
    expect(notice.history.map((h: { version: number }) => h.version)).toEqual([2, 1]);

    const job = await createPublishedJob(ws);
    const page = (await ctx.agent().get(`/v1/public/careers/${ws.slug}/jobs/${job.publicSlug}`).expect(200)).body;
    expect(page.privacyNotice.version).toBe('v2');
    expect(page.privacyNotice.text).toContain('Mise à jour.');
  });

  it('informe un candidat collecté indirectement et trace la version', async () => {
    const { candidateId } = await setup();
    const before = (await recruiter.agent.get(`/v1/privacy/candidates/${candidateId}`).expect(200)).body;
    expect(before.infoStatus).toBe('to_inform');
    const overview = (await recruiter.agent.get('/v1/privacy/overview').expect(200)).body;
    expect(overview.toInform.some((t: { candidateId: string }) => t.candidateId === candidateId)).toBe(true);

    const after = (await recruiter.agent.post(`/v1/privacy/candidates/${candidateId}/inform`).expect(201)).body;
    expect(after).toMatchObject({ infoStatus: 'informed', noticeVersion: 'v2' });
    await ctx.flushOutbox();
    expect(ctx.mailer.sent.some((m) => m.type === 'email.privacy_notice')).toBe(true);
    await hm.agent.post(`/v1/privacy/candidates/${candidateId}/inform`).expect(403);
    await other.agent.get(`/v1/privacy/candidates/${candidateId}`).expect(404);
  });
});

describe('US-11.3 — Conservation et archivage', () => {
  it('archive les candidatures refusées après le délai, avec un accès restreint et tracé', async () => {
    const settings = (await ws.agent.get('/v1/privacy/settings').expect(200)).body;
    await recruiter.agent.put('/v1/privacy/settings', { ...settings, activeGraceDays: 0 }).expect(403);
    await ws.agent.put('/v1/privacy/settings', { ...settings, activeGraceDays: 0, updatedAt: undefined }).expect(200);
    await ws.agent.put('/v1/privacy/settings', { ...settings, activeGraceDays: 0, updatedAt: undefined }).expect(409);

    const { stage, applicationId, candidateId } = await setup();
    await reject(applicationId, stage('rejected'));
    await ctx.owner.query(`UPDATE applications SET closed_at = now() - interval '1 day' WHERE id = $1`, [applicationId]);
    await ctx.owner.query(`UPDATE candidates SET created_at = now() - interval '2 days' WHERE id = $1`, [candidateId]);

    const summary = (await ws.agent.post('/v1/privacy/retention/run').expect(201)).body;
    expect(summary.applicationsArchived).toBeGreaterThanOrEqual(1);
    expect(summary.candidatesArchived).toBeGreaterThanOrEqual(1);

    // Hors base active : invisible des écrans habituels.
    await recruiter.agent.get(`/v1/candidates/${candidateId}`).expect(404);
    await recruiter.agent.get(`/v1/applications/${applicationId}`).expect(404);

    const found = (await ws.agent.get('/v1/privacy/archive').expect(200)).body;
    expect(found.some((c: { id: string }) => c.id === candidateId)).toBe(true);
    await ws.agent.post(`/v1/privacy/archive/${candidateId}/open`, { reason: 'court' }).expect(422);
    const opened = (await ws.agent.post(`/v1/privacy/archive/${candidateId}/open`, { reason: 'Contrôle suite à réclamation' }).expect(201)).body;
    expect(opened.applications[0].status).toBe('rejected');
    expect(opened.retainUntil).toBeTruthy();
    await recruiter.agent.get('/v1/privacy/archive').expect(403);
    await other.agent.post(`/v1/privacy/archive/${candidateId}/open`, { reason: 'Contrôle suite à réclamation' }).expect(404);
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['retention.job.executed', 'archive.accessed']));
  });

  it('en mode revue, une échéance crée une tâche ; le gel légal bloque l’anonymisation', async () => {
    const { candidateId } = await setup();
    await ctx.owner.query(`UPDATE candidates SET pool_until = now() - interval '1 day' WHERE id = $1`, [candidateId]);
    // Candidature encore active : pas d'échéance de vivier.
    await ws.agent.post('/v1/privacy/retention/run').expect(201);
    expect((await ws.agent.get('/v1/privacy/tasks').expect(200)).body.some((t: { candidate: { id: string } }) => t.candidate.id === candidateId)).toBe(false);

    const { rows } = await ctx.owner.query(`SELECT id FROM applications WHERE candidate_id = $1`, [candidateId]);
    await ctx.owner.query(`UPDATE applications SET status = 'withdrawn', closed_at = now() WHERE id = $1`, [rows[0].id]);
    await ws.agent.post('/v1/privacy/retention/run').expect(201);
    await ws.agent.post('/v1/privacy/retention/run').expect(201); // idempotent
    const tasks = (await ws.agent.get('/v1/privacy/tasks').expect(200)).body.filter((t: { candidate: { id: string } }) => t.candidate.id === candidateId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].kind).toBe('pool_expired');

    await ws.agent.put(`/v1/privacy/candidates/${candidateId}/legal-hold`, { reason: 'Contentieux prud’homal' }).expect(200);
    const blocked = await ws.agent.post(`/v1/privacy/tasks/${tasks[0].id}/anonymize`).expect(409);
    expect(blocked.body.error.code).toBe('LEGAL_HOLD');
    await ws.agent.post(`/v1/privacy/candidates/${candidateId}/legal-hold/release`).expect(201);
    await ws.agent.post(`/v1/privacy/tasks/${tasks[0].id}/anonymize`).expect(204);

    const { rows: c } = await ctx.owner.query(`SELECT first_name, email, anonymized_at FROM candidates WHERE id = $1`, [candidateId]);
    expect(c[0]).toMatchObject({ first_name: 'Candidat', email: null });
    expect(c[0].anonymized_at).not.toBeNull();
    await recruiter.agent.post(`/v1/privacy/tasks/${tasks[0].id}/dismiss`, { reason: 'x'.repeat(5) }).expect(403);
  });
});

describe('US-11.2 — Demandes de droits', () => {
  it('effacement : réception, vérification, anonymisation complète et preuves', async () => {
    const { applicationId, candidateId } = await setup();
    await recruiter.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'Très bon échange.' }).expect(201);
    const req = (
      await recruiter.agent
        .post('/v1/privacy/requests', { type: 'erasure', candidateId, requesterName: 'Camille', requesterEmail: 'camille@candidat.test', details: 'Merci de supprimer mes données.' })
        .expect(201)
    ).body;
    expect(req.status).toBe('received');
    expect(new Date(req.dueAt).getTime() - new Date(req.receivedAt).getTime()).toBe(30 * 86_400_000);

    await ws.agent.post(`/v1/privacy/requests/${req.id}/complete`, { outcome: 'anonymize', resolution: 'Effacé' }).expect(409);
    await recruiter.agent.post(`/v1/privacy/requests/${req.id}/verify`, { method: 'Réponse depuis l’adresse connue' }).expect(403);
    await ws.agent.post(`/v1/privacy/requests/${req.id}/verify`, { method: 'Réponse depuis l’adresse connue' }).expect(201);
    await ws.agent.post(`/v1/privacy/requests/${req.id}/complete`, { outcome: 'done', resolution: 'x'.repeat(5) }).expect(422);
    const done = (await ws.agent.post(`/v1/privacy/requests/${req.id}/complete`, { outcome: 'anonymize', resolution: 'Données effacées.', processorsNotified: true }).expect(201)).body;
    expect(done.status).toBe('completed');
    expect(done.events.map((e: { type: string }) => e.type)).toEqual(['received', 'verified', 'completed:anonymize', 'processors_notified']);

    const { rows: comments } = await ctx.owner.query(`SELECT body FROM comments WHERE application_id = $1`, [applicationId]);
    expect(comments[0].body).not.toContain('Très bon');
    const { rows: docs } = await ctx.owner.query(`SELECT 1 FROM candidate_documents WHERE candidate_id = $1`, [candidateId]);
    expect(docs).toHaveLength(0);
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['privacy.request.created', 'candidate.anonymized', 'privacy.request.completed']));
    await other.agent.get(`/v1/privacy/requests/${req.id}`).expect(404);
  });

  it('accès : export JSON téléchargeable et tracé ; limitation : plus d’automatisation', async () => {
    const { candidateId } = await setup();
    const access = (await recruiter.agent.post('/v1/privacy/requests', { type: 'access', candidateId, requesterName: 'A', requesterEmail: 'a@candidat.test' }).expect(201)).body;
    await ws.agent.post(`/v1/privacy/requests/${access.id}/verify`, { method: 'Pièce d’identité vérifiée' }).expect(201);
    const done = (await ws.agent.post(`/v1/privacy/requests/${access.id}/complete`, { outcome: 'done', resolution: 'Export transmis.' }).expect(201)).body;
    expect(done.accessExportUrl).toBeTruthy();
    const file = await ws.agent.get(`/v1/privacy/requests/${access.id}/access-export`).expect(200);
    const json = JSON.parse(file.text);
    expect(json.profile.email).toContain('@candidat.test');
    expect(json.applications).toHaveLength(1);
    await recruiter.agent.get(`/v1/privacy/requests/${access.id}/access-export`).expect(403);

    const restriction = (await recruiter.agent.post('/v1/privacy/requests', { type: 'restriction', candidateId, requesterName: 'A', requesterEmail: 'a@candidat.test' }).expect(201)).body;
    await ws.agent.post(`/v1/privacy/requests/${restriction.id}/verify`, { method: 'Pièce d’identité vérifiée' }).expect(201);
    await ws.agent.post(`/v1/privacy/requests/${restriction.id}/complete`, { outcome: 'done', resolution: 'Traitement limité.' }).expect(201);
    expect((await ws.agent.get(`/v1/privacy/candidates/${candidateId}`).expect(200)).body.restricted).toBe(true);
    await hm.agent.post('/v1/privacy/requests', { type: 'access', requesterName: 'A', requesterEmail: 'a@candidat.test' }).expect(403);
  });
});

describe('Effacement — journaux append-only', () => {
  it('le drapeau d’effacement autorise la mise à jour des textes libres, jamais la suppression ni l’audit', async () => {
    const client = await ctx.owner.connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(`UPDATE application_stage_history SET comment = NULL WHERE tenant_id = $1`, [ws.tenantId])).rejects.toThrow(/append-only/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SELECT set_config('talentflow.erasure', 'on', true)`);
      await client.query(`UPDATE application_stage_history SET comment = NULL WHERE tenant_id = $1`, [ws.tenantId]);
      await expect(client.query(`DELETE FROM application_stage_history WHERE tenant_id = $1`, [ws.tenantId])).rejects.toThrow(/append-only/);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SELECT set_config('talentflow.erasure', 'on', true)`);
      await expect(client.query(`UPDATE audit_events SET metadata = '{}' WHERE tenant_id = $1`, [ws.tenantId])).rejects.toThrow(/append-only/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('Journal d’audit', () => {
  it('consultable par l’Admin, filtrable et paginé', async () => {
    const page = (await ws.agent.get('/v1/audit-events?action=export.generated').expect(200)).body;
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((e: { action: string }) => e.action === 'export.generated')).toBe(true);
    expect(page.items[0].label).toBe('Export généré');
    const all = (await ws.agent.get('/v1/audit-events').expect(200)).body;
    expect(all.nextCursor).toBeTruthy();
    const next = (await ws.agent.get(`/v1/audit-events?cursor=${encodeURIComponent(all.nextCursor)}`).expect(200)).body;
    expect(next.items[0].id).not.toBe(all.items[0].id);
    await recruiter.agent.get('/v1/audit-events').expect(403);
    const foreign = (await other.agent.get('/v1/audit-events').expect(200)).body;
    const mineIds = new Set(all.items.map((x: { id: string }) => x.id));
    expect(foreign.items.some((e: { id: string }) => mineIds.has(e.id))).toBe(false);
  });
});
