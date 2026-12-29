import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  auditActions,
  createCandidate,
  createPublishedJob,
  createTestContext,
  createWorkspace,
  interviewInput,
  parisDate,
  PDF,
  type Agent,
  type TestContext,
  type Workspace,
} from './helpers';

let ctx: TestContext;
let ws: Workspace;
let recruiter: Awaited<ReturnType<typeof addMember>>;
let hm: Awaited<ReturnType<typeof addMember>>;
let interviewer: Awaited<ReturnType<typeof addMember>>;
let interviewer2: Awaited<ReturnType<typeof addMember>>;

beforeAll(async () => {
  ctx = await createTestContext();
  ws = await createWorkspace(ctx);
  recruiter = await addMember(ctx, ws, 'recruiter');
  hm = await addMember(ctx, ws, 'hiring_manager');
  interviewer = await addMember(ctx, ws, 'interviewer');
  interviewer2 = await addMember(ctx, ws, 'interviewer');
});
afterAll(async () => {
  await ctx.close();
});

async function setup(fields: Record<string, string> = {}) {
  const job = await createPublishedJob(ws);
  const c = await createCandidate(ws, { jobId: job.id, email: `${Math.random().toString(36).slice(2)}@candidat.test`, ...fields });
  return { job, candidateId: c.id, applicationId: c.applications[0]!.id };
}

async function schedule(applicationId: string, participantIds: string[], overrides: Record<string, unknown> = {}, agent: Agent = recruiter.agent) {
  return (await agent.post(`/v1/applications/${applicationId}/interviews`, interviewInput(participantIds, overrides)).expect(201)).body;
}

/** Entretien déjà passé (hier), pour pouvoir soumettre une évaluation. */
const past = { date: parisDate(-1), time: '10:00' };

describe('US-06.1 — Équipe de recrutement', () => {
  it('un Hiring Manager ajouté à l’équipe accède à l’offre, puis la perd une fois retiré', async () => {
    const { job, candidateId } = await setup();
    await hm.agent.get(`/v1/jobs/${job.id}`).expect(404);

    const before = ctx.mailer.sent.length;
    const team = (await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(200)).body;
    expect(team.map((m: { userId: string }) => m.userId)).toEqual([hm.userId]);
    await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(200);
    await ctx.flushOutbox();
    // Une seule notification, à la première assignation.
    expect(ctx.mailer.sent.slice(before).filter((m) => m.type === 'email.team_assignment')).toHaveLength(1);

    await hm.agent.get(`/v1/jobs/${job.id}`).expect(200);
    const profile = (await hm.agent.get(`/v1/candidates/${candidateId}`).expect(200)).body;
    expect(profile.email).toBeUndefined();

    await recruiter.agent.delete(`/v1/jobs/${job.id}/team/${hm.userId}`).expect(200);
    await hm.agent.get(`/v1/jobs/${job.id}`).expect(404);
    await hm.agent.get(`/v1/candidates/${candidateId}`).expect(404);
    expect(await auditActions(ctx, ws.tenantId)).toEqual(expect.arrayContaining(['job.team_member_added', 'job.team_member_removed']));
  });

  it('refuse un membre désactivé et réserve la gestion à l’équipe recrutement', async () => {
    const { job } = await setup();
    const gone = await addMember(ctx, ws, 'interviewer');
    await ws.agent.post(`/v1/tenants/${ws.tenantId}/members/${gone.membershipId}/disable`).expect(200);
    const res = await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: gone.userId }).expect(422);
    expect(res.body.error.fields.userId).toBeDefined();
    await interviewer.agent.post(`/v1/jobs/${job.id}/team`, { userId: interviewer.userId }).expect(403);
    await hm.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(403);
  });
});

describe('US-07.1 — Entretiens', () => {
  it('planifie un entretien, notifie chaque participant avec une invitation calendrier', async () => {
    const { applicationId } = await setup();
    const before = ctx.mailer.sent.length;
    const interview = await schedule(applicationId, [interviewer.userId, recruiter.userId]);
    expect(interview.status).toBe('scheduled');
    expect(interview.phase).toBe('upcoming');
    expect(interview.participants).toHaveLength(2);
    // 14:30 à Paris = 13:30 ou 12:30 UTC selon l'heure d'été : la durée est respectée.
    expect(new Date(interview.endAt).getTime() - new Date(interview.startAt).getTime()).toBe(45 * 60_000);

    await ctx.flushOutbox();
    const mails = ctx.mailer.sent.slice(before).filter((m) => m.type === 'email.interview');
    expect(mails.map((m) => ('to' in m.payload ? m.payload.to : null)).sort()).toEqual([interviewer.email, recruiter.email].sort());
    const rendered = ctx.mailer.render(mails[0]!)!;
    expect(rendered.icalEvent?.method).toBe('REQUEST');
    expect(rendered.icalEvent?.content).toContain(`UID:${interview.id}@talentflow`);
  });

  it('refuse une heure inexistante au passage à l’heure d’été et une durée invalide', async () => {
    const { applicationId } = await setup();
    const gap = await recruiter.agent
      .post(`/v1/applications/${applicationId}/interviews`, interviewInput([interviewer.userId], { date: '2027-03-28', time: '02:30' }))
      .expect(422);
    expect(gap.body.error.fields.time[0]).toMatch(/heure d’été/);
    const res = await recruiter.agent
      .post(`/v1/applications/${applicationId}/interviews`, interviewInput([interviewer.userId], { durationMinutes: 5, timezone: 'Mars/Olympus' }))
      .expect(422);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(['durationMinutes', 'timezone']);
  });

  it('un Interviewer ne voit que ses entretiens, avec le contexte minimal', async () => {
    const { applicationId, candidateId } = await setup({ phone: '+33612345678' });
    await ws.agent.upload(`/v1/candidates/${candidateId}/documents`, {}, { name: 'cv.pdf', content: PDF }).expect(201);
    const mine = await schedule(applicationId, [interviewer.userId]);
    const other = await schedule(applicationId, [interviewer2.userId], { time: '16:00' });

    const list = (await interviewer.agent.get('/v1/interviews?when=upcoming&mine=true').expect(200)).body.items;
    expect(list.map((i: { id: string }) => i.id)).toContain(mine.id);
    expect(list.map((i: { id: string }) => i.id)).not.toContain(other.id);
    await interviewer.agent.get(`/v1/interviews/${other.id}`).expect(404);

    const detail = (await interviewer.agent.get(`/v1/interviews/${mine.id}`).expect(200)).body;
    expect(JSON.stringify(detail)).not.toMatch(/candidat\.test|\+336|salary/);
    expect(detail.candidateContext.city).toBeNull();
    expect(detail.canManage).toBe(false);
    const doc = detail.candidateContext.documents[0];
    await interviewer.agent.get(`/v1/interviews/${mine.id}/documents/${doc.id}/download`).expect(200);
    // Le profil candidat complet reste inaccessible.
    await interviewer.agent.get(`/v1/candidates/${candidateId}`).expect(403);
    await interviewer.agent.get(`/v1/applications/${applicationId}`).expect(403);
  });

  it('déplace un entretien avec contrôle de version et prévient les participants retirés', async () => {
    const { applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId, interviewer2.userId]);
    await ctx.flushOutbox();
    const before = ctx.mailer.sent.length;

    const moved = (
      await recruiter.agent
        .patch(`/v1/interviews/${interview.id}`, { ...interviewInput([interviewer.userId], { time: '15:00' }), version: interview.version })
        .expect(200)
    ).body;
    expect(moved.participants.map((p: { id: string }) => p.id)).toEqual([interviewer.userId]);
    await recruiter.agent
      .patch(`/v1/interviews/${interview.id}`, { ...interviewInput([interviewer.userId], { time: '16:00' }), version: interview.version })
      .expect(409);

    await ctx.flushOutbox();
    const mails = ctx.mailer.sent.slice(before).filter((m) => m.type === 'email.interview') as { payload: { to: string; change: string } }[];
    expect(mails.find((m) => m.payload.to === interviewer.email)?.payload.change).toBe('rescheduled');
    expect(mails.find((m) => m.payload.to === interviewer2.email)?.payload.change).toBe('cancelled');
    await interviewer2.agent.get(`/v1/interviews/${interview.id}`).expect(404);
  });

  it('annule avec un motif et signale les chevauchements', async () => {
    const { applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId], { date: parisDate(10), time: '09:00', durationMinutes: 60 });
    const conflicts = (
      await recruiter.agent
        .post('/v1/interviews/conflicts', { date: parisDate(10), time: '09:30', durationMinutes: 30, timezone: 'Europe/Paris', participantIds: [interviewer.userId] })
        .expect(200)
    ).body;
    expect(conflicts.map((c: { interviewId: string }) => c.interviewId)).toContain(interview.id);

    await recruiter.agent.post(`/v1/interviews/${interview.id}/cancel`, { reason: '', version: 0 }).expect(422);
    const cancelled = (await recruiter.agent.post(`/v1/interviews/${interview.id}/cancel`, { reason: 'Candidat indisponible', version: 0 }).expect(200)).body;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancelReason).toBe('Candidat indisponible');
    const after = (
      await recruiter.agent
        .post('/v1/interviews/conflicts', { date: parisDate(10), time: '09:30', durationMinutes: 30, timezone: 'Europe/Paris', participantIds: [interviewer.userId] })
        .expect(200)
    ).body;
    expect(after.map((c: { interviewId: string }) => c.interviewId)).not.toContain(interview.id);
  });

  it('réserve la planification à l’équipe recrutement et aux candidatures en cours', async () => {
    const { job, applicationId } = await setup();
    await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(200);
    await hm.agent.post(`/v1/applications/${applicationId}/interviews`, interviewInput([hm.userId])).expect(403);
    await interviewer.agent.post(`/v1/applications/${applicationId}/interviews`, interviewInput([interviewer.userId])).expect(403);

    const rejected = job.stages.find((s) => s.key === 'rejected')!.id;
    await recruiter.agent.post(`/v1/applications/${applicationId}/stage-transitions`, { toStageId: rejected, expectedVersion: 0, reason: 'other' }).expect(200);
    const res = await recruiter.agent.post(`/v1/applications/${applicationId}/interviews`, interviewInput([interviewer.userId])).expect(409);
    expect(res.body.error.code).toBe('APPLICATION_CLOSED');
  });
});

describe('US-06.2 — Scorecards', () => {
  const answers = (level: string | null) => ({
    competences_metier: { level, note: 'Exemples concrets sur un projet de migration.' },
    experience_pertinente: { level },
  });

  it('conserve un brouillon, refuse une soumission incomplète puis verrouille la scorecard soumise', async () => {
    const { applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId], past);

    const draft = (await interviewer.agent.put(`/v1/interviews/${interview.id}/scorecard`, { answers: answers(null), comment: 'Brouillon' }).expect(200)).body;
    expect(draft.status).toBe('draft');

    const incomplete = await interviewer.agent.post(`/v1/interviews/${interview.id}/scorecard/submit`, { answers: { competences_metier: { level: 'meets' } } }).expect(422);
    expect(incomplete.body.error.code).toBe('SCORECARD_INCOMPLETE');
    expect(Object.keys(incomplete.body.error.fields)).toEqual(['answers.experience_pertinente']);
    const kept = (await interviewer.agent.get(`/v1/interviews/${interview.id}`).expect(200)).body;
    expect(kept.myScorecardDetail.answers.competences_metier.level).toBe('meets');

    const submitted = (
      await interviewer.agent
        .post(`/v1/interviews/${interview.id}/scorecard/submit`, { answers: answers('meets'), recommendation: 'continue', ignored: true })
        .expect(200)
    ).body;
    expect(submitted.myScorecardDetail.status).toBe('submitted');
    expect(submitted.myScorecardDetail.submittedAt).toBeTruthy();
    // Double soumission sans effet, modification refusée.
    await interviewer.agent.post(`/v1/interviews/${interview.id}/scorecard/submit`, { answers: answers('exceeds') }).expect(200);
    const locked = await interviewer.agent.put(`/v1/interviews/${interview.id}/scorecard`, { answers: answers('exceeds') }).expect(409);
    expect(locked.body.error.code).toBe('SCORECARD_LOCKED');
    expect(await auditActions(ctx, ws.tenantId)).toContain('scorecard.submitted');
  });

  it('masque le feedback des autres jusqu’à sa propre soumission', async () => {
    const { applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId, interviewer2.userId], past);
    await interviewer.agent.post(`/v1/interviews/${interview.id}/scorecard/submit`, { answers: answers('exceeds') }).expect(200);

    const hidden = (await interviewer2.agent.get(`/v1/interviews/${interview.id}`).expect(200)).body;
    expect(hidden.otherScorecards).toEqual([]);
    expect(hidden.otherScorecardsHidden).toBe(true);
    expect(hidden.otherSubmittedCount).toBe(1);

    const revealed = (await interviewer2.agent.post(`/v1/interviews/${interview.id}/scorecard/submit`, { answers: answers('meets') }).expect(200)).body;
    expect(revealed.otherScorecards).toHaveLength(1);
    expect(revealed.otherScorecards[0].answers.competences_metier.level).toBe('exceeds');

    // L'équipe recrutement (non participante) voit tout.
    const forRecruiter = (await recruiter.agent.get(`/v1/applications/${applicationId}`).expect(200)).body;
    expect(forRecruiter.scorecards).toHaveLength(2);
  });

  it('refuse la soumission avant l’entretien, hors participation ou sur un entretien annulé', async () => {
    const { applicationId } = await setup();
    const future = await schedule(applicationId, [interviewer.userId]);
    await interviewer.agent.put(`/v1/interviews/${future.id}/scorecard`, { answers: answers('meets') }).expect(200);
    const early = await interviewer.agent.post(`/v1/interviews/${future.id}/scorecard/submit`, { answers: answers('meets') }).expect(409);
    expect(early.body.error.code).toBe('SCORECARD_TOO_EARLY');

    const res = await recruiter.agent.put(`/v1/interviews/${future.id}/scorecard`, { answers: answers('meets') }).expect(403);
    expect(res.body.error.code).toBe('NOT_A_PARTICIPANT');

    await recruiter.agent.post(`/v1/interviews/${future.id}/cancel`, { reason: 'Report', version: 0 }).expect(200);
    await interviewer.agent.put(`/v1/interviews/${future.id}/scorecard`, { answers: answers('meets') }).expect(409);
  });

  it('rouvre une scorecard soumise, de façon tracée', async () => {
    const { applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId], past);
    const submitted = (await interviewer.agent.post(`/v1/interviews/${interview.id}/scorecard/submit`, { answers: answers('meets') }).expect(200)).body;
    const id = submitted.myScorecardDetail.id;
    await interviewer.agent.post(`/v1/scorecards/${id}/reopen`, { reason: 'x' }).expect(403);
    await recruiter.agent.post(`/v1/scorecards/${id}/reopen`, { reason: 'Critère mal renseigné' }).expect(200);
    await interviewer.agent.put(`/v1/interviews/${interview.id}/scorecard`, { answers: answers('exceeds') }).expect(200);
    const timeline = (await recruiter.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
    expect(timeline.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['scorecard.submitted', 'scorecard.reopened']));
  });

  it('versionne la grille : une évaluation commencée garde ses critères, un critère sur la personne est refusé', async () => {
    const { job, applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId], past);
    await interviewer.agent.put(`/v1/interviews/${interview.id}/scorecard`, { answers: answers('meets') }).expect(200);

    const bad = await recruiter.agent
      .put(`/v1/jobs/${job.id}/scorecard-template`, {
        criteria: [{ label: 'Culture fit', definition: 'Bonne impression générale', required: true }],
        hideFeedbackUntilSubmitted: true,
      })
      .expect(422);
    expect(bad.body.error.fields['criteria.0.label']).toBeDefined();

    const v2 = (
      await recruiter.agent
        .put(`/v1/jobs/${job.id}/scorecard-template`, {
          criteria: [{ label: 'Maîtrise de PostgreSQL', definition: 'Modélisation, index, transactions.', required: true }],
          hideFeedbackUntilSubmitted: false,
        })
        .expect(200)
    ).body;
    expect(v2.version).toBe(2);
    expect(v2.criteria[0].key).toBe('maitrise_de_postgresql');

    const detail = (await interviewer.agent.get(`/v1/interviews/${interview.id}`).expect(200)).body;
    expect(detail.criteria.map((c: { key: string }) => c.key)).toEqual(['competences_metier', 'experience_pertinente', 'communication']);
  });
});

describe('EP-06 — Commentaires et notes privées', () => {
  it('commentaires d’équipe partagés, notes privées réservées à l’équipe recrutement', async () => {
    const { job, applicationId } = await setup();
    await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(200);
    await schedule(applicationId, [interviewer.userId]);

    await recruiter.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'Prétentions à vérifier', visibility: 'private' }).expect(201);
    const team = (await interviewer.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'Disponible le matin', visibility: 'team' }).expect(201)).body;
    await hm.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'Note', visibility: 'private' }).expect(403);
    await interviewer.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'Note', visibility: 'private' }).expect(403);

    const forHm = (await hm.agent.get(`/v1/applications/${applicationId}/comments`).expect(200)).body;
    expect(forHm.map((c: { body: string }) => c.body)).toEqual(['Disponible le matin']);
    const forRecruiter = (await recruiter.agent.get(`/v1/applications/${applicationId}/comments`).expect(200)).body;
    expect(forRecruiter).toHaveLength(2);
    const hmTimeline = (await hm.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
    expect(JSON.stringify(hmTimeline)).not.toContain('Prétentions');

    // Seul l'auteur modifie ; la suppression laisse une trace.
    await recruiter.agent.patch(`/v1/comments/${team.id}`, { body: 'Modifié' }).expect(403);
    const edited = (await interviewer.agent.patch(`/v1/comments/${team.id}`, { body: 'Disponible le matin, sauf lundi' }).expect(200)).body;
    expect(edited.body).toBe('Disponible le matin, sauf lundi');
    await interviewer.agent.delete(`/v1/comments/${team.id}`).expect(204);
    const timeline = (await recruiter.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
    expect(timeline.find((e: { id: string }) => e.id === team.id).type).toBe('comment.deleted');
    expect(JSON.stringify(timeline)).not.toContain('sauf lundi');
  });

  it('un Interviewer sans entretien sur la candidature n’y a pas accès', async () => {
    const { applicationId } = await setup();
    await interviewer2.agent.get(`/v1/applications/${applicationId}/comments`).expect(404);
    await interviewer2.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'x' }).expect(404);
  });
});

describe('US-08.1 — Emails depuis une candidature', () => {
  const templates = async () => (await recruiter.agent.get('/v1/email-templates').expect(200)).body as { id: string; name: string; subject: string; body: string; version: number }[];

  it('prévisualise, signale les variables manquantes et envoie avec le statut réel', async () => {
    const { applicationId } = await setup();
    const invitation = (await templates()).find((t) => t.name === 'Invitation à un entretien')!;
    const noInterview = (
      await recruiter.agent.post(`/v1/applications/${applicationId}/emails/preview`, { templateId: invitation.id, subject: invitation.subject, body: invitation.body }).expect(200)
    ).body;
    expect(noInterview.canSend).toBe(false);
    expect(noInterview.missingVariables).toEqual(expect.arrayContaining(['entretien.date']));
    await recruiter.agent.post(`/v1/applications/${applicationId}/emails`, { templateId: invitation.id, subject: invitation.subject, body: invitation.body }).expect(422);

    const interview = await schedule(applicationId, [interviewer.userId], { date: '2027-01-12', time: '14:30' });
    const preview = (
      await recruiter.agent
        .post(`/v1/applications/${applicationId}/emails/preview`, { templateId: invitation.id, interviewId: interview.id, subject: invitation.subject, body: invitation.body })
        .expect(200)
    ).body;
    expect(preview.canSend).toBe(true);
    expect(preview.body).toContain('Bonjour Camille');
    expect(preview.body).toContain('mardi 12 janvier 2027 à 14:30 (Europe/Paris)');

    const sent = (
      await recruiter.agent
        .post(`/v1/applications/${applicationId}/emails`, { templateId: invitation.id, interviewId: interview.id, subject: invitation.subject, body: invitation.body })
        .set('idempotency-key', 'email-key-0001')
        .expect(201)
    ).body;
    expect(sent.status).toBe('queued');
    const again = (
      await recruiter.agent
        .post(`/v1/applications/${applicationId}/emails`, { templateId: invitation.id, interviewId: interview.id, subject: invitation.subject, body: invitation.body })
        .set('idempotency-key', 'email-key-0001')
        .expect(201)
    ).body;
    expect(again.id).toBe(sent.id);

    await ctx.flushOutbox();
    const delivered = ctx.mailer.sent.filter((m) => m.type === 'email.candidate_message.resolved' && m.payload.communicationId === sent.id);
    expect(delivered).toHaveLength(1);
    const timeline = (await recruiter.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
    expect(timeline.find((e: { id: string }) => e.id === sent.id).type).toBe('email.sent');
  });

  it('n’affiche jamais « envoyé » après un échec du fournisseur', async () => {
    const { applicationId } = await setup();
    const sent = (await recruiter.agent.post(`/v1/applications/${applicationId}/emails`, { subject: 'Bonjour', body: 'Bonjour {{candidat.prenom}}' }).expect(201)).body;
    ctx.mailer.failing = true;
    try {
      await ctx.flushOutbox();
      const queued = (await recruiter.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
      expect(queued.find((e: { id: string }) => e.id === sent.id).type).toBe('email.queued');
      // Dernière tentative : le message part en dead letter.
      await ctx.owner.query(`UPDATE outbox_events SET attempts = 7, available_at = now() WHERE payload->>'communicationId' = $1`, [sent.id]);
      await ctx.flushOutbox();
    } finally {
      ctx.mailer.failing = false;
    }
    const failed = (await recruiter.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
    expect(failed.find((e: { id: string }) => e.id === sent.id).type).toBe('email.failed');
  });

  it('bloque les variables inconnues et les candidats sans email ; réservé à l’équipe recrutement', async () => {
    const { job, applicationId } = await setup();
    const res = await recruiter.agent.post(`/v1/applications/${applicationId}/emails`, { subject: 'Offre', body: 'Votre salaire : {{offre.salaire}}' }).expect(422);
    expect(res.body.error.meta.unknownVariables).toEqual(['offre.salaire']);
    await recruiter.agent.post('/v1/email-templates', { name: 'Mauvais', subject: 'x', body: '{{inconnue}}' }).expect(422);

    const noEmail = await createCandidate(ws, { jobId: job.id });
    const blocked = await recruiter.agent.post(`/v1/applications/${noEmail.applications[0]!.id}/emails`, { subject: 'x', body: 'y' }).expect(422);
    expect(blocked.body.error.message).toMatch(/adresse email/);

    await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(200);
    await hm.agent.post(`/v1/applications/${applicationId}/emails`, { subject: 'x', body: 'y' }).expect(403);
    await interviewer.agent.get('/v1/email-templates').expect(403);
  });

  it('gère les modèles avec contrôle de version et désactivation', async () => {
    const created = (await recruiter.agent.post('/v1/email-templates', { name: 'Relance', subject: 'Relance {{offre.titre}}', body: 'Bonjour {{candidat.prenom}}' }).expect(201)).body;
    await recruiter.agent.patch(`/v1/email-templates/${created.id}`, { active: false, version: created.version }).expect(200);
    await recruiter.agent.patch(`/v1/email-templates/${created.id}`, { name: 'Autre', version: created.version }).expect(409);
    const { applicationId } = await setup();
    const preview = (
      await recruiter.agent.post(`/v1/applications/${applicationId}/emails/preview`, { templateId: created.id, subject: created.subject, body: created.body }).expect(200)
    ).body;
    expect(preview.blockers).toContain('Ce modèle est désactivé.');
  });
});

describe('US-08.2 — Timeline de la candidature', () => {
  it('classe les évènements, pagine sans doublon et masque les adresses pour le Hiring Manager', async () => {
    const { job, applicationId } = await setup();
    await recruiter.agent.post(`/v1/jobs/${job.id}/team`, { userId: hm.userId }).expect(200);
    for (let i = 0; i < 3; i++) await recruiter.agent.post(`/v1/applications/${applicationId}/comments`, { body: `Commentaire ${i}` }).expect(201);
    await schedule(applicationId, [interviewer.userId]);
    await recruiter.agent.post(`/v1/applications/${applicationId}/emails`, { subject: 'Bonjour', body: 'Bonjour {{candidat.prenom}}' }).expect(201);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: { id: string }[]; nextCursor: string | null } = (
        await recruiter.agent.get(`/v1/applications/${applicationId}/timeline?limit=2${cursor ? `&cursor=${cursor}` : ''}`).expect(200)
      ).body;
      seen.push(...page.items.map((e) => e.id));
      cursor = page.nextCursor;
    } while (cursor);
    const all = (await recruiter.agent.get(`/v1/applications/${applicationId}/timeline?limit=100`).expect(200)).body.items;
    expect(seen).toEqual(all.map((e: { id: string }) => e.id));
    expect(new Set(seen).size).toBe(seen.length);
    expect(all.at(-1).type).toBe('application.created');
    const dates = all.map((e: { at: string }) => e.at);
    expect([...dates].sort().reverse()).toEqual(dates);

    const forHm = (await hm.agent.get(`/v1/applications/${applicationId}/timeline`).expect(200)).body.items;
    const email = forHm.find((e: { type: string }) => e.type.startsWith('email.'));
    expect(email.communication.recipient).toBeUndefined();
    expect(all.find((e: { type: string }) => e.type.startsWith('email.')).communication.recipient).toMatch(/@candidat\.test/);
  });
});

describe('Isolation entre tenants', () => {
  it('les ressources de collaboration d’un autre tenant sont introuvables', async () => {
    const other = await createWorkspace(ctx);
    const { job, applicationId } = await setup();
    const interview = await schedule(applicationId, [interviewer.userId]);
    const comment = (await recruiter.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'Interne' }).expect(201)).body;
    const template = (await templates()).at(0)!;

    await other.agent.get(`/v1/applications/${applicationId}`).expect(404);
    await other.agent.get(`/v1/applications/${applicationId}/timeline`).expect(404);
    await other.agent.post(`/v1/applications/${applicationId}/comments`, { body: 'x' }).expect(404);
    await other.agent.get(`/v1/interviews/${interview.id}`).expect(404);
    await other.agent.post(`/v1/interviews/${interview.id}/cancel`, { reason: 'x', version: 0 }).expect(404);
    await other.agent.patch(`/v1/comments/${comment.id}`, { body: 'x' }).expect(404);
    await other.agent.patch(`/v1/email-templates/${template.id}`, { name: 'Pirate', version: template.version }).expect(404);
    await other.agent.get(`/v1/jobs/${job.id}/team`).expect(404);
    await other.agent.post(`/v1/jobs/${job.id}/team`, { userId: other.userId }).expect(404);
    const list = (await other.agent.get('/v1/interviews?when=upcoming').expect(200)).body.items;
    expect(list).toEqual([]);
  });

  async function templates() {
    return (await recruiter.agent.get('/v1/email-templates').expect(200)).body as { id: string; version: number }[];
  }
});
