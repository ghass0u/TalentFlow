import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { ReadStream } from 'node:fs';
import {
  can,
  PROVIDER_INFO,
  zonedTimeToUtc,
  type DocumentDto,
  type InterviewConflictDto,
  type InterviewDto,
  type InterviewSummaryDto,
  type Page,
  type RescheduleInterviewInput,
  type ScheduleInterviewInput,
  normalizeCriterion,
  type ScorecardCriterion,
  type ScorecardDto,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import {
  applications,
  candidateDocuments,
  candidates,
  integrationConnections,
  interviewEvents,
  interviewParticipants,
  interviews,
  jobs,
  memberships,
  scorecardSubmissions,
  scorecardTemplates,
  users,
} from '../db/schema';
import { FileStorage } from '../files/storage.service';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from '../recruiting/access';
import { decodeCursor, encodeCursor } from '../recruiting/pagination';
import { currentScorecardTemplate } from './defaults';

/** Délai après la fin de l'entretien au-delà duquel une scorecard non soumise est « en retard ». */
export const SCORECARD_DUE_HOURS = 24;

type InterviewRow = typeof interviews.$inferSelect;

function toWindow(input: { date: string; time: string; durationMinutes: number; timezone: string }) {
  const start = zonedTimeToUtc(input.date, input.time, input.timezone);
  if (!start) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
      time: ['Cette heure n’existe pas ce jour-là (passage à l’heure d’été).'],
    });
  }
  return { start, end: new Date(start.getTime() + input.durationMinutes * 60_000) };
}

/** Entretiens (US-07.1) : planification, déplacement, annulation, contexte minimal pour l'interviewer. */
@Injectable()
export class InterviewsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly storage: FileStorage,
  ) {}

  // ─── Lecture ────────────────────────────────────────────────────────────────

  async list(
    auth: AuthContext,
    q: { when: 'upcoming' | 'past'; mine: boolean; applicationId?: string; cursor?: string; limit: number },
  ): Promise<Page<InterviewSummaryDto>> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const now = new Date();
      const conditions: SQL[] = [this.access.interviewScope(auth)];
      if (q.applicationId) conditions.push(eq(interviews.applicationId, q.applicationId));
      if (q.mine) {
        conditions.push(sql`EXISTS (SELECT 1 FROM interview_participants ip WHERE ip.interview_id = "interviews"."id" AND ip.user_id = ${auth.userId})`);
      }
      if (!q.applicationId) {
        conditions.push(q.when === 'upcoming' ? and(gt(interviews.endAt, now), eq(interviews.status, 'scheduled'))! : or(lt(interviews.endAt, now), eq(interviews.status, 'cancelled'))!);
      }
      const after = decodeCursor(q.cursor, ['at', 'id'] as const);
      const asc_ = q.when === 'upcoming' && !q.applicationId;
      if (after) {
        const at = new Date(after.at);
        conditions.push(
          asc_
            ? or(gt(interviews.startAt, at), and(eq(interviews.startAt, at), gt(interviews.id, after.id)))!
            : or(lt(interviews.startAt, at), and(eq(interviews.startAt, at), lt(interviews.id, after.id)))!,
        );
      }
      const rows = await tx
        .select()
        .from(interviews)
        .where(and(...conditions))
        .orderBy(...(asc_ ? [asc(interviews.startAt), asc(interviews.id)] : [desc(interviews.startAt), desc(interviews.id)]))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page.at(-1);
      return {
        items: await this.summaries(tx, auth, page),
        nextCursor: rows.length > q.limit && last ? encodeCursor({ at: last.startAt.toISOString(), id: last.id }) : null,
      };
    });
  }

  async get(auth: AuthContext, interviewId: string): Promise<InterviewDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => this.loadDto(tx, auth, interviewId));
  }

  /** Chevauchements pour les participants (affichés, non bloquants — US-07.1). */
  async conflicts(
    auth: AuthContext,
    input: { date: string; time: string; durationMinutes: number; timezone: string; participantIds: string[]; excludeInterviewId?: string },
  ): Promise<InterviewConflictDto[]> {
    const { start, end } = toWindow(input);
    return this.db.withTenant(auth.tenantId, (tx) => this.findConflicts(tx, input.participantIds, start, end, input.excludeInterviewId));
  }

  // ─── Planification ──────────────────────────────────────────────────────────

  async schedule(auth: AuthContext, applicationId: string, input: ScheduleInterviewInput, requestId: string | null): Promise<InterviewDto> {
    const { start, end } = toWindow(input);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { application, job } = await this.access.getApplication(tx, auth, applicationId, { forUpdate: true });
      if (application.status !== 'active') {
        throw new AppError(409, 'APPLICATION_CLOSED', 'Rouvrez la candidature avant de planifier un entretien.');
      }
      if (job.status === 'closed') throw new AppError(409, 'INVALID_JOB_STATUS', 'L’offre est clôturée.');
      const participantIds = [...new Set(input.participantIds)];
      await this.assertActiveMembers(tx, participantIds);

      const id = newId();
      await tx.insert(interviews).values({
        id,
        tenantId: auth.tenantId,
        applicationId,
        jobId: job.id,
        kind: input.kind,
        startAt: start,
        endAt: end,
        timezone: input.timezone,
        location: input.location ?? null,
        meetingUrl: input.meetingUrl ?? null,
        instructions: input.instructions ?? null,
        createdBy: auth.userId,
      });
      await tx.insert(interviewParticipants).values(participantIds.map((userId) => ({ tenantId: auth.tenantId, interviewId: id, userId })));
      await tx.insert(interviewEvents).values({
        id: newId(),
        tenantId: auth.tenantId,
        interviewId: id,
        applicationId,
        type: 'scheduled',
        actorId: auth.userId,
        startAt: start,
        timezone: input.timezone,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'interview.scheduled',
        resourceType: 'interview',
        resourceId: id,
        metadata: { applicationId, participants: participantIds.length },
        requestId,
      });
      const [row] = await tx.select().from(interviews).where(eq(interviews.id, id));
      await this.notify(tx, auth, row!, participantIds, 'scheduled');
      await this.outbox.enqueue(tx, auth.tenantId, { type: 'event.interview_scheduled', payload: { interviewId: id, applicationId } });
      return this.loadDto(tx, auth, id);
    });
  }

  async reschedule(auth: AuthContext, interviewId: string, input: RescheduleInterviewInput, requestId: string | null): Promise<InterviewDto> {
    const { start, end } = toWindow(input);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.access.getInterview(tx, auth, interviewId, { forUpdate: true });
      if (current.status === 'cancelled') throw new AppError(409, 'INTERVIEW_CANCELLED', 'Cet entretien est annulé.');
      if (current.version !== input.version) throw Errors.conflict({ version: current.version });

      const before = await this.participantIds(tx, interviewId);
      const after = [...new Set(input.participantIds)];
      await this.assertActiveMembers(tx, after.filter((u) => !before.includes(u)));
      const removed = before.filter((u) => !after.includes(u));
      const added = after.filter((u) => !before.includes(u));

      const timeChanged = current.startAt.getTime() !== start.getTime() || current.endAt.getTime() !== end.getTime() || current.timezone !== input.timezone;
      const placeChanged = (current.location ?? null) !== (input.location ?? null) || (current.meetingUrl ?? null) !== (input.meetingUrl ?? null);
      const notifyAll = timeChanged || placeChanged || current.kind !== input.kind;

      const sequence = current.sequence + (notifyAll || added.length || removed.length ? 1 : 0);
      await tx
        .update(interviews)
        .set({
          kind: input.kind,
          startAt: start,
          endAt: end,
          timezone: input.timezone,
          location: input.location ?? null,
          meetingUrl: input.meetingUrl ?? null,
          instructions: input.instructions ?? null,
          sequence,
          version: current.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(interviews.id, interviewId));
      if (removed.length) {
        await tx.delete(interviewParticipants).where(and(eq(interviewParticipants.interviewId, interviewId), inArray(interviewParticipants.userId, removed)));
      }
      if (added.length) {
        await tx.insert(interviewParticipants).values(added.map((userId) => ({ tenantId: auth.tenantId, interviewId, userId })));
      }
      if (notifyAll || added.length || removed.length) {
        await tx.insert(interviewEvents).values({
          id: newId(),
          tenantId: auth.tenantId,
          interviewId,
          applicationId: current.applicationId,
          type: 'rescheduled',
          actorId: auth.userId,
          startAt: start,
          timezone: input.timezone,
        });
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'interview.rescheduled',
          resourceType: 'interview',
          resourceId: interviewId,
          metadata: { timeChanged, placeChanged, added: added.length, removed: removed.length },
          requestId,
        });
        const [row] = await tx.select().from(interviews).where(eq(interviews.id, interviewId));
        // Les participants retirés reçoivent une annulation, les nouveaux une invitation.
        if (removed.length) await this.notify(tx, auth, row!, removed, 'cancelled', 'Vous ne participez plus à cet entretien.');
        if (added.length) await this.notify(tx, auth, row!, added, 'scheduled');
        const kept = after.filter((u) => before.includes(u));
        if (notifyAll && kept.length) await this.notify(tx, auth, row!, kept, 'rescheduled');
        await this.outbox.enqueue(tx, auth.tenantId, {
          type: 'event.interview_rescheduled',
          payload: { interviewId, applicationId: current.applicationId },
        });
      }
      return this.loadDto(tx, auth, interviewId);
    });
  }

  async cancel(auth: AuthContext, interviewId: string, input: { reason: string; version: number }, requestId: string | null): Promise<InterviewDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.access.getInterview(tx, auth, interviewId, { forUpdate: true });
      if (current.status === 'cancelled') return this.loadDto(tx, auth, interviewId);
      if (current.version !== input.version) throw Errors.conflict({ version: current.version });
      const now = new Date();
      await tx
        .update(interviews)
        .set({ status: 'cancelled', cancelReason: input.reason, cancelledAt: now, sequence: current.sequence + 1, version: current.version + 1, updatedAt: now })
        .where(eq(interviews.id, interviewId));
      await tx.insert(interviewEvents).values({
        id: newId(),
        tenantId: auth.tenantId,
        interviewId,
        applicationId: current.applicationId,
        type: 'cancelled',
        actorId: auth.userId,
        startAt: current.startAt,
        timezone: current.timezone,
        reason: input.reason,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'interview.cancelled',
        resourceType: 'interview',
        resourceId: interviewId,
        requestId,
      });
      const [row] = await tx.select().from(interviews).where(eq(interviews.id, interviewId));
      await this.notify(tx, auth, row!, await this.participantIds(tx, interviewId), 'cancelled', input.reason);
      await this.outbox.enqueue(tx, auth.tenantId, { type: 'event.interview_cancelled', payload: { interviewId, applicationId: current.applicationId } });
      return this.loadDto(tx, auth, interviewId);
    });
  }

  /** CV du candidat, accessible aux participants de l'entretien (« CV si autorisé », PRD §2.3). */
  async openDocument(
    auth: AuthContext,
    interviewId: string,
    documentId: string,
    requestId: string | null,
  ): Promise<{ stream: ReadStream; filename: string; mimeType: string; size: number }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const interview = await this.access.getInterview(tx, auth, interviewId);
      const [doc] = await tx
        .select({ doc: candidateDocuments })
        .from(candidateDocuments)
        .innerJoin(applications, eq(applications.candidateId, candidateDocuments.candidateId))
        .where(and(eq(candidateDocuments.id, documentId), eq(applications.id, interview.applicationId)));
      if (!doc || doc.doc.scanStatus !== 'clean') throw Errors.notFound();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'document.downloaded',
        resourceType: 'candidate_document',
        resourceId: documentId,
        metadata: { via: 'interview', interviewId },
        requestId,
      });
      return { stream: this.storage.read(doc.doc.storageKey), filename: doc.doc.filename, mimeType: doc.doc.mimeType, size: doc.doc.size };
    });
  }

  // ─── Construction des DTO ───────────────────────────────────────────────────

  async loadDto(tx: Tx, auth: AuthContext, interviewId: string): Promise<InterviewDto> {
    const interview = await this.access.getInterview(tx, auth, interviewId);
    const [summary] = await this.summaries(tx, auth, [interview]);
    const [ctx] = await tx
      .select({
        candidateId: candidates.id,
        headline: candidates.headline,
        city: candidates.city,
        hideFeedback: jobs.hideFeedbackUntilSubmitted,
        creatorName: users.name,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .leftJoin(users, eq(users.id, interview.createdBy ?? sql`NULL`))
      .where(eq(applications.id, interview.applicationId));

    const documents = await tx
      .select()
      .from(candidateDocuments)
      .where(and(eq(candidateDocuments.candidateId, ctx!.candidateId), eq(candidateDocuments.scanStatus, 'clean')))
      .orderBy(desc(candidateDocuments.createdAt));

    const submissions = await this.scorecardsFor(tx, [interviewId]);
    const mine = submissions.find((s) => s.interviewer.id === auth.userId) ?? null;
    const others = submissions.filter((s) => s.interviewer.id !== auth.userId && s.status === 'submitted');
    const isParticipant = summary!.participants.some((p) => p.id === auth.userId);
    // Masquage anti-ancrage : un participant ne voit pas les autres avis avant d'avoir soumis le sien.
    // Toujours vrai pour un Interviewer (matrice : « R après soumission »), selon l'offre pour les autres rôles.
    const hidden = isParticipant && mine?.status !== 'submitted' && (auth.role === 'interviewer' || ctx!.hideFeedback);
    const template = mine ? null : await currentScorecardTemplate(tx, auth.tenantId, interview.jobId);

    return {
      ...summary!,
      instructions: interview.instructions,
      cancelReason: interview.cancelReason,
      createdBy: interview.createdBy ? { id: interview.createdBy, name: ctx!.creatorName ?? '—' } : null,
      version: interview.version,
      candidateContext: {
        headline: ctx!.headline,
        city: this.access.isTenantWide(auth) || auth.role === 'hiring_manager' ? ctx!.city : null,
        documents: documents.map(
          (d): DocumentDto => ({ id: d.id, filename: d.filename, mimeType: d.mimeType, size: d.size, scanStatus: d.scanStatus, createdAt: d.createdAt.toISOString() }),
        ),
      },
      criteria: mine ? mine.criteria : (template!.criteria as ScorecardCriterion[]).map(normalizeCriterion),
      myScorecardDetail: mine,
      otherScorecards: hidden ? [] : others,
      otherScorecardsHidden: hidden && others.length > 0,
      otherSubmittedCount: others.length,
      canManage: can(auth.role, 'interviews.manage') && this.access.isTenantWide(auth),
      canSubmitScorecard: isParticipant && interview.status === 'scheduled',
    };
  }

  async summaries(tx: Tx, auth: AuthContext, rows: InterviewRow[]): Promise<InterviewSummaryDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [context, participants] = await Promise.all([
      tx
        .select({
          interviewId: interviews.id,
          candidateId: candidates.id,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          jobId: jobs.id,
          jobTitle: jobs.title,
        })
        .from(interviews)
        .innerJoin(applications, eq(applications.id, interviews.applicationId))
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .innerJoin(jobs, eq(jobs.id, interviews.jobId))
        .where(inArray(interviews.id, ids)),
      tx
        .select({ interviewId: interviewParticipants.interviewId, userId: users.id, name: users.name, status: scorecardSubmissions.status })
        .from(interviewParticipants)
        .innerJoin(users, eq(users.id, interviewParticipants.userId))
        .leftJoin(
          scorecardSubmissions,
          and(eq(scorecardSubmissions.interviewId, interviewParticipants.interviewId), eq(scorecardSubmissions.interviewerId, interviewParticipants.userId)),
        )
        .where(inArray(interviewParticipants.interviewId, ids))
        .orderBy(asc(users.name)),
    ]);
    const now = Date.now();
    return rows.map((r) => {
      const c = context.find((x) => x.interviewId === r.id)!;
      const people = participants
        .filter((p) => p.interviewId === r.id)
        .map((p) => ({ id: p.userId, name: p.name, scorecard: (p.status ?? 'none') as 'none' | 'draft' | 'submitted' }));
      const me = people.find((p) => p.id === auth.userId);
      const phase = r.status === 'cancelled' ? 'cancelled' : r.endAt.getTime() > now ? 'upcoming' : 'past';
      const due = r.endAt.getTime() + SCORECARD_DUE_HOURS * 3_600_000 < now;
      const overdue =
        phase === 'past' && due && (me ? me.scorecard !== 'submitted' : people.some((p) => p.scorecard !== 'submitted'));
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        phase,
        startAt: r.startAt.toISOString(),
        endAt: r.endAt.toISOString(),
        timezone: r.timezone,
        location: r.location,
        meetingUrl: r.meetingUrl,
        candidate: { id: c.candidateId, name: `${c.firstName} ${c.lastName}` },
        job: { id: c.jobId, title: c.jobTitle },
        applicationId: r.applicationId,
        participants: people,
        myScorecard: me ? me.scorecard : null,
        scorecardOverdue: overdue,
      };
    });
  }

  /** Scorecards (brouillons compris) des entretiens donnés ; filtrer ensuite selon le lecteur. */
  async scorecardsFor(tx: Tx, interviewIds: string[]): Promise<(ScorecardDto & { interviewId: string })[]> {
    if (interviewIds.length === 0) return [];
    const rows = await tx
      .select({ s: scorecardSubmissions, criteria: scorecardTemplates.criteria, name: users.name })
      .from(scorecardSubmissions)
      .innerJoin(scorecardTemplates, eq(scorecardTemplates.id, scorecardSubmissions.templateId))
      .innerJoin(users, eq(users.id, scorecardSubmissions.interviewerId))
      .where(inArray(scorecardSubmissions.interviewId, interviewIds))
      .orderBy(asc(scorecardSubmissions.submittedAt));
    return rows.map(({ s, criteria, name }) => ({
      id: s.id,
      interviewId: s.interviewId,
      interviewer: { id: s.interviewerId, name },
      status: s.status,
      criteria: (criteria as ScorecardCriterion[]).map(normalizeCriterion),
      answers: s.answers as ScorecardDto['answers'],
      comment: s.comment,
      recommendation: s.recommendation,
      submittedAt: s.submittedAt?.toISOString() ?? null,
      updatedAt: s.updatedAt.toISOString(),
      version: s.version,
    }));
  }

  // ─── Utilitaires ────────────────────────────────────────────────────────────

  private async participantIds(tx: Tx, interviewId: string): Promise<string[]> {
    const rows = await tx.select({ userId: interviewParticipants.userId }).from(interviewParticipants).where(eq(interviewParticipants.interviewId, interviewId));
    return rows.map((r) => r.userId);
  }

  private async assertActiveMembers(tx: Tx, userIds: string[]) {
    if (userIds.length === 0) return;
    const rows = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(and(inArray(memberships.userId, userIds), eq(memberships.status, 'active')));
    if (rows.length !== userIds.length) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
        participantIds: ['Les participants doivent être des membres actifs de l’espace.'],
      });
    }
  }

  private async findConflicts(tx: Tx, userIds: string[], start: Date, end: Date, excludeId?: string): Promise<InterviewConflictDto[]> {
    if (userIds.length === 0) return [];
    const rows = await tx
      .select({ userId: interviewParticipants.userId, name: users.name, interviewId: interviews.id, startAt: interviews.startAt, endAt: interviews.endAt })
      .from(interviewParticipants)
      .innerJoin(interviews, eq(interviews.id, interviewParticipants.interviewId))
      .innerJoin(users, eq(users.id, interviewParticipants.userId))
      .where(
        and(
          inArray(interviewParticipants.userId, userIds),
          eq(interviews.status, 'scheduled'),
          lt(interviews.startAt, end),
          gt(interviews.endAt, start),
          ...(excludeId ? [ne(interviews.id, excludeId)] : []),
        ),
      )
      .orderBy(asc(interviews.startAt));
    return rows.map((r) => ({ ...r, startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString() }));
  }

  private async notify(
    tx: Tx,
    auth: AuthContext,
    interview: InterviewRow,
    userIds: string[],
    change: 'scheduled' | 'rescheduled' | 'cancelled',
    reason?: string | null,
  ) {
    if (userIds.length === 0) return;
    const [ctx] = await tx
      .select({ firstName: candidates.firstName, lastName: candidates.lastName, jobTitle: jobs.title })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(eq(applications.id, interview.applicationId));
    const people = await tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, [...userIds, auth.userId]));
    const organizer = people.find((p) => p.id === auth.userId);
    // Agenda connecté et synchronisé (Lot 4) : l'invitation .ics est omise pour éviter un doublon.
    const synced = await tx
      .select({ userId: integrationConnections.userId, provider: integrationConnections.provider, settings: integrationConnections.settings })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.kind, 'calendar'), eq(integrationConnections.status, 'active'), inArray(integrationConnections.userId, userIds)));
    const calendarOf = (userId: string) => {
      const c = synced.find((x) => x.userId === userId && (x.settings as { syncEnabled?: boolean }).syncEnabled !== false);
      return c ? PROVIDER_INFO[c.provider].label : null;
    };
    for (const p of people.filter((x) => userIds.includes(x.id))) {
      await this.outbox.enqueue(tx, auth.tenantId, {
        type: 'email.interview',
        payload: {
          to: p.email,
          name: p.name,
          change,
          interviewId: interview.id,
          sequence: interview.sequence,
          startAt: interview.startAt.toISOString(),
          endAt: interview.endAt.toISOString(),
          timezone: interview.timezone,
          kind: interview.kind,
          jobTitle: ctx!.jobTitle,
          candidateName: `${ctx!.firstName} ${ctx!.lastName}`,
          location: interview.location,
          meetingUrl: interview.meetingUrl,
          reason: reason ?? null,
          organizerName: organizer?.name ?? 'L’équipe recrutement',
          calendarSynced: calendarOf(p.id),
        },
      });
    }
  }
}

