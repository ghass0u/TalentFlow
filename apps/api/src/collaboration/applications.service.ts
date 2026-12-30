import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  can,
  formatInZone,
  REJECTION_REASONS,
  WITHDRAWAL_REASONS,
  type ApplicationDetailDto,
  type ApplicationEventDto,
  type Page,
} from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { DbService, type Tx } from '../db/db.service';
import {
  applicationStageHistory,
  candidates,
  comments,
  communications,
  interviewEvents,
  interviews,
  jobStages,
  scorecardEvents,
  scorecardSubmissions,
  sources,
  users,
} from '../db/schema';
import { RecruitingAccess } from '../recruiting/access';
import { decodeCursor, encodeCursor } from '../recruiting/pagination';
import { toStageDto } from '../recruiting/jobs.service';
import { CommentsService } from './comments.service';
import { toCommunicationDto } from './emails.service';
import { InterviewsService } from './interviews.service';

const fromStage = alias(jobStages, 'from_stage');
const toStage = alias(jobStages, 'to_stage');
const REASONS: Record<string, string> = { ...REJECTION_REASONS, ...WITHDRAWAL_REASONS };

/** Vue « candidature » (US-08.2) : synthèse et timeline des interactions, filtrée selon le rôle. */
@Injectable()
export class ApplicationsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly interviewsService: InterviewsService,
    private readonly commentsService: CommentsService,
  ) {}

  async get(auth: AuthContext, applicationId: string): Promise<ApplicationDetailDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { application, job } = await this.access.getApplication(tx, auth, applicationId);
      const [row] = await tx
        .select({ c: candidates, source: sources.name })
        .from(candidates)
        .leftJoin(sources, sql`${sources.id} = ${application.sourceId}`)
        .where(eq(candidates.id, application.candidateId));
      const stages = await tx
        .select()
        .from(jobStages)
        .where(and(eq(jobStages.jobId, job.id), eq(jobStages.isActive, true)))
        .orderBy(asc(jobStages.position));
      const interviewRows = await tx
        .select()
        .from(interviews)
        .where(eq(interviews.applicationId, applicationId))
        .orderBy(desc(interviews.startAt));
      const summaries = await this.interviewsService.summaries(tx, auth, interviewRows);

      // Feedback : uniquement les scorecards soumises ; masquées pour un participant qui n'a pas encore soumis la sienne.
      const all = await this.interviewsService.scorecardsFor(
        tx,
        interviewRows.map((i) => i.id),
      );
      const visible = all.filter((s) => {
        if (s.status !== 'submitted') return false;
        const interview = summaries.find((i) => i.id === s.interviewId)!;
        const mine = interview.participants.find((p) => p.id === auth.userId);
        if (!mine || s.interviewer.id === auth.userId) return true;
        return !(job.hideFeedbackUntilSubmitted && mine.scorecard !== 'submitted');
      });

      const c = row!.c;
      const tenantWide = this.access.isTenantWide(auth);
      return {
        id: application.id,
        status: application.status,
        version: application.version,
        appliedAt: application.appliedAt.toISOString(),
        stageEnteredAt: application.stageEnteredAt.toISOString(),
        outcomeReason: application.outcomeReason,
        source: row!.source,
        stage: toStageDto(stages.find((s) => s.id === application.currentStageId) ?? (await this.stage(tx, application.currentStageId))),
        candidate: {
          id: c.id,
          name: `${c.firstName} ${c.lastName}`,
          firstName: c.firstName,
          headline: c.headline,
          ...(this.access.seesContactDetails(auth) ? { email: c.email } : {}),
          hasEmail: Boolean(c.email),
        },
        job: { id: job.id, title: job.title, status: job.status, stages: stages.map(toStageDto) },
        interviews: summaries,
        scorecards: visible.map(({ interviewId: _i, ...s }) => s),
        permissions: {
          move: can(auth.role, 'pipeline.move') && tenantWide,
          comment: can(auth.role, 'comments.write'),
          privateNotes: this.commentsService.canSeePrivate(auth, true),
          scheduleInterview: can(auth.role, 'interviews.manage') && tenantWide && application.status === 'active' && job.status !== 'closed',
          sendEmail: can(auth.role, 'emails.send') && tenantWide,
        },
      };
    });
  }

  /**
   * Timeline paginée (curseur sur date + id). Chaque source est lue avec la même
   * borne puis fusionnée : la pagination reste stable quel que soit le volume.
   */
  async timeline(auth: AuthContext, applicationId: string, cursor: string | undefined, limit: number): Promise<Page<ApplicationEventDto>> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getApplication(tx, auth, applicationId);
      const after = decodeCursor(cursor, ['at', 'id'] as const);
      // Comparaison à la milliseconde : les horodatages PostgreSQL ont une précision à la microseconde.
      const ms = (col: AnyColumn) => sql`date_trunc('milliseconds', ${col})`;
      const before = (at: AnyColumn, id: AnyColumn): SQL | undefined =>
        after
          ? sql`(${ms(at)} < ${new Date(after.at)} OR (${ms(at)} = ${new Date(after.at)} AND ${id} < ${after.id}))`
          : undefined;
      const order = (at: AnyColumn, id: AnyColumn) => [sql`${ms(at)} DESC`, desc(id)];
      const seePrivate = this.commentsService.canSeePrivate(auth, true);
      const withRecipient = this.access.seesContactDetails(auth);
      const n = limit + 1;
      const events: ApplicationEventDto[] = [];

      const history = await tx
        .select({ h: applicationStageHistory, from: fromStage.label, to: toStage.label, actor: users.name })
        .from(applicationStageHistory)
        .innerJoin(toStage, eq(toStage.id, applicationStageHistory.toStageId))
        .leftJoin(fromStage, eq(fromStage.id, applicationStageHistory.fromStageId))
        .leftJoin(users, eq(users.id, applicationStageHistory.actorId))
        .where(and(eq(applicationStageHistory.applicationId, applicationId), before(applicationStageHistory.changedAt, applicationStageHistory.id)))
        .orderBy(...order(applicationStageHistory.changedAt, applicationStageHistory.id))
        .limit(n);
      for (const r of history) {
        const created = r.h.fromStageId === null;
        events.push({
          id: r.h.id,
          type: created ? 'application.created' : 'stage.changed',
          at: r.h.changedAt.toISOString(),
          actor: r.h.actorId ? { id: r.h.actorId, name: r.actor ?? '—' } : null,
          summary: created ? `Candidature créée à l’étape « ${r.to} »` : `Déplacée de « ${r.from} » vers « ${r.to} »`,
          detail: [r.h.reason ? `Motif : ${REASONS[r.h.reason] ?? r.h.reason}` : null, r.h.comment].filter(Boolean).join(' — ') || null,
        });
      }

      const commentRows = await tx
        .select({ c: comments, name: users.name })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.authorId))
        .where(
          and(
            eq(comments.applicationId, applicationId),
            ...(seePrivate ? [] : [eq(comments.visibility, 'team')]),
            before(comments.createdAt, comments.id),
          ),
        )
        .orderBy(...order(comments.createdAt, comments.id))
        .limit(n);
      for (const r of commentRows) {
        const deleted = Boolean(r.c.deletedAt);
        events.push({
          id: r.c.id,
          type: deleted ? 'comment.deleted' : 'comment.added',
          at: r.c.createdAt.toISOString(),
          actor: { id: r.c.authorId, name: r.name },
          summary: deleted ? 'Commentaire supprimé par son auteur' : r.c.visibility === 'private' ? 'Note privée' : 'Commentaire',
          ...(deleted ? {} : { comment: this.commentsService.toDto(auth, r.c, r.name) }),
          private: r.c.visibility === 'private',
        });
      }

      const interviewRows = await tx
        .select({ e: interviewEvents, actor: users.name, kind: interviews.kind })
        .from(interviewEvents)
        .innerJoin(interviews, eq(interviews.id, interviewEvents.interviewId))
        .leftJoin(users, eq(users.id, interviewEvents.actorId))
        .where(and(eq(interviewEvents.applicationId, applicationId), before(interviewEvents.createdAt, interviewEvents.id)))
        .orderBy(...order(interviewEvents.createdAt, interviewEvents.id))
        .limit(n);
      for (const r of interviewRows) {
        const when = formatInZone(r.e.startAt.toISOString(), r.e.timezone);
        events.push({
          id: r.e.id,
          type: `interview.${r.e.type}`,
          at: r.e.createdAt.toISOString(),
          actor: r.e.actorId ? { id: r.e.actorId, name: r.actor ?? '—' } : null,
          summary: { scheduled: 'Entretien planifié', rescheduled: 'Entretien modifié', cancelled: 'Entretien annulé' }[r.e.type],
          detail: r.e.type === 'cancelled' ? `Prévu le ${when}${r.e.reason ? ` — Motif : ${r.e.reason}` : ''}` : when,
          interviewId: r.e.interviewId,
        });
      }

      const scorecardRows = await tx
        .select({ e: scorecardEvents, actor: users.name, interviewId: scorecardSubmissions.interviewId })
        .from(scorecardEvents)
        .innerJoin(scorecardSubmissions, eq(scorecardSubmissions.id, scorecardEvents.submissionId))
        .leftJoin(users, eq(users.id, scorecardEvents.actorId))
        .where(and(eq(scorecardEvents.applicationId, applicationId), before(scorecardEvents.createdAt, scorecardEvents.id)))
        .orderBy(...order(scorecardEvents.createdAt, scorecardEvents.id))
        .limit(n);
      for (const r of scorecardRows) {
        events.push({
          id: r.e.id,
          type: r.e.type === 'submitted' ? 'scorecard.submitted' : 'scorecard.reopened',
          at: r.e.createdAt.toISOString(),
          actor: r.e.actorId ? { id: r.e.actorId, name: r.actor ?? '—' } : null,
          summary: r.e.type === 'submitted' ? 'Évaluation soumise' : 'Évaluation rouverte',
          detail: r.e.reason ?? null,
          interviewId: r.interviewId,
        });
      }

      const commRows = await tx
        .select({ c: communications, name: users.name })
        .from(communications)
        .leftJoin(users, eq(users.id, communications.createdBy))
        .where(and(eq(communications.applicationId, applicationId), before(communications.createdAt, communications.id)))
        .orderBy(...order(communications.createdAt, communications.id))
        .limit(n);
      for (const r of commRows) {
        events.push({
          id: r.c.id,
          type: `email.${r.c.status}`,
          at: r.c.createdAt.toISOString(),
          actor: r.c.createdBy ? { id: r.c.createdBy, name: r.name ?? '—' } : null,
          summary: {
            queued: 'Email en cours d’envoi',
            sent: 'Email envoyé',
            failed: 'Échec de l’envoi d’un email',
            delivered: 'Email remis',
            bounced: 'Email non distribué',
          }[r.c.status],
          detail: r.c.subject,
          communication: toCommunicationDto(r.c, r.name, withRecipient),
        });
      }

      events.sort((a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1));
      const items = events.slice(0, limit);
      const last = items.at(-1);
      return { items, nextCursor: events.length > limit && last ? encodeCursor({ at: last.at, id: last.id }) : null };
    });
  }

  private async stage(tx: Tx, id: string) {
    const [s] = await tx.select().from(jobStages).where(eq(jobStages.id, id));
    return s!;
  }
}

