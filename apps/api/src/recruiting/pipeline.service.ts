import { Injectable } from '@nestjs/common';
import { and, asc, count, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  OPEN_OFFER_STATUSES,
  REJECTION_REASONS,
  TERMINAL_CATEGORIES,
  WITHDRAWAL_REASONS,
  type ApplicationCardDto,
  type ApplicationStatus,
  type Page,
  type PipelineDto,
  type StageCategory,
  type StageTransitionInput,
  type TagDto,
} from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, isUniqueViolation, type Tx } from '../db/db.service';
import {
  applicationStageHistory,
  applications,
  candidateTags,
  candidates,
  jobStages,
  offers,
  sources,
  tags,
  users,
} from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from './access';
import { toStageDto } from './jobs.service';
import { decodeCursor, encodeCursor, escapeLike } from './pagination';

const ownerUser = alias(users, 'app_owner');
const COLUMN_PAGE_SIZE = 20;

export interface ApplicationFilters {
  q?: string;
  stageIds?: string[];
  sourceIds?: string[];
  ownerIds?: string[];
  tagIds?: string[];
  status?: ApplicationStatus[];
}

const statusForCategory = (category: StageCategory): ApplicationStatus =>
  category === 'hired' || category === 'rejected' || category === 'withdrawn' ? category : 'active';

const notAllowed = (message: string) => new AppError(422, 'TRANSITION_NOT_ALLOWED', message);

@Injectable()
export class PipelineService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly outbox: OutboxService,
  ) {}

  /** Vue Kanban (US-05.1) : une colonne par étape active, compteur et première page de cartes. */
  async pipeline(auth: AuthContext, jobId: string, filters: ApplicationFilters): Promise<PipelineDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId);
      const stages = await tx
        .select()
        .from(jobStages)
        .where(and(eq(jobStages.jobId, jobId), eq(jobStages.isActive, true)))
        .orderBy(asc(jobStages.position));

      const where = this.filterConditions(jobId, filters);
      const counts = await tx
        .select({ stageId: applications.currentStageId, n: count() })
        .from(applications)
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .where(where)
        .groupBy(applications.currentStageId);
      const countByStage = new Map(counts.map((c) => [c.stageId, c.n]));

      const columns = await Promise.all(
        stages.map(async (stage) => {
          const page = await this.cards(tx, jobId, { ...filters, stageIds: [stage.id] }, undefined, COLUMN_PAGE_SIZE);
          return { stage: toStageDto(stage), count: countByStage.get(stage.id) ?? 0, cards: page.items, nextCursor: page.nextCursor };
        }),
      );
      return { job: { id: job.id, title: job.title, status: job.status }, columns };
    });
  }

  /** Liste paginée des candidatures d'une offre (vue liste et pagination de colonne). */
  async list(
    auth: AuthContext,
    jobId: string,
    filters: ApplicationFilters,
    cursor: string | undefined,
    limit: number,
  ): Promise<Page<ApplicationCardDto>> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getJob(tx, auth, jobId);
      return this.cards(tx, jobId, filters, cursor, limit);
    });
  }

  /**
   * Transition d'étape (US-05.2). Règles :
   * - même étape : aucune modification (idempotent) ;
   * - verrou optimiste sur la version de la candidature ;
   * - étape de la même offre, active ;
   * - « Embauché·e » uniquement depuis une étape « Offre » ;
   * - étapes terminales Refusée / Retirée : motif standardisé obligatoire ;
   * - depuis une étape terminale : seule la réouverture vers une étape en cours est permise.
   */
  async transition(auth: AuthContext, applicationId: string, input: StageTransitionInput): Promise<ApplicationCardDto> {
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        await this.transitionInTx(tx, auth, applicationId, input);
        return this.card(tx, applicationId);
      });
    } catch (err) {
      if (isUniqueViolation(err, 'applications_active_uq')) {
        throw new AppError(409, 'APPLICATION_EXISTS', 'Cette personne a déjà une candidature en cours sur cette offre.');
      }
      throw err;
    }
  }

  /**
   * Transition dans la transaction appelante (issue d'une offre, clôture du
   * recrutement) : mêmes règles, historique et événement que le déplacement manuel.
   */
  async transitionInTx(tx: Tx, auth: AuthContext, applicationId: string, input: StageTransitionInput, opts: { skipVersionCheck?: boolean; fromOffer?: boolean } = {}): Promise<void> {
    {
      {
        const { application } = await this.access.getApplication(tx, auth, applicationId, { forUpdate: true });

        if (application.currentStageId === input.toStageId) return;
        if (!opts.skipVersionCheck && application.version !== input.expectedVersion) {
          throw Errors.conflict({ version: application.version, stageId: application.currentStageId });
        }

        const stages = await tx
          .select()
          .from(jobStages)
          .where(and(eq(jobStages.jobId, application.jobId), inArray(jobStages.id, [application.currentStageId, input.toStageId])));
        const from = stages.find((s) => s.id === application.currentStageId)!;
        const to = stages.find((s) => s.id === input.toStageId);
        if (!to || !to.isActive) throw notAllowed('Cette étape n’existe pas dans le pipeline de l’offre.');

        const fromStatus = statusForCategory(from.category);
        const toStatus = statusForCategory(to.category);

        if (fromStatus !== 'active' && toStatus !== 'active') {
          throw notAllowed('Rouvrez d’abord la candidature en la déplaçant vers une étape en cours.');
        }
        if (to.category === 'hired' && from.category !== 'offer') {
          throw notAllowed('Une candidature passe par l’étape « Offre » avant « Embauché·e ».');
        }

        // Proposition d'embauche en cours : son issue passe par l'offre (US-13.1), pas par le pipeline.
        if (!opts.fromOffer && TERMINAL_CATEGORIES.includes(to.category)) {
          const [open] = await tx
            .select({ id: offers.id, status: offers.status })
            .from(offers)
            .where(and(eq(offers.applicationId, applicationId), inArray(offers.status, [...OPEN_OFFER_STATUSES])))
            .limit(1);
          if (open) {
            throw new AppError(
              409,
              'OFFER_IN_PROGRESS',
              to.category === 'hired'
                ? 'Une proposition d’embauche est en cours : enregistrez son acceptation depuis l’onglet « Proposition ».'
                : 'Une proposition d’embauche est en cours : retirez-la ou enregistrez la réponse avant de clore la candidature.',
              undefined,
              { offerId: open.id },
            );
          }
        }

        let reason: string | null = null;
        if (to.category === 'rejected' || to.category === 'withdrawn') {
          const allowed = to.category === 'rejected' ? REJECTION_REASONS : WITHDRAWAL_REASONS;
          if (!input.reason || !(input.reason in allowed)) {
            throw new AppError(422, 'REASON_REQUIRED', 'Sélectionnez un motif.', { reason: ['Motif requis'] });
          }
          reason = input.reason;
        }

        const now = new Date();
        await tx
          .update(applications)
          .set({
            currentStageId: to.id,
            status: toStatus,
            stageEnteredAt: now,
            closedAt: toStatus === 'active' ? null : now,
            outcomeReason: toStatus === 'active' ? null : reason ?? to.category,
            version: application.version + 1,
            updatedAt: now,
          })
          .where(eq(applications.id, applicationId));
        await tx.insert(applicationStageHistory).values({
          id: newId(),
          tenantId: auth.tenantId,
          applicationId,
          fromStageId: from.id,
          toStageId: to.id,
          actorId: auth.userId,
          reason,
          comment: input.comment || null,
          changedAt: now,
        });
        await this.outbox.enqueue(tx, auth.tenantId, {
          type: 'event.application_stage_changed',
          payload: { applicationId, jobId: application.jobId, fromStageId: from.id, toStageId: to.id },
        });
      }
    }
  }

  private filterConditions(jobId: string, f: ApplicationFilters): SQL {
    const conditions: (SQL | undefined)[] = [eq(applications.jobId, jobId), isNull(applications.archivedAt)];
    if (f.stageIds?.length) conditions.push(inArray(applications.currentStageId, f.stageIds));
    if (f.sourceIds?.length) conditions.push(inArray(applications.sourceId, f.sourceIds));
    if (f.ownerIds?.length) conditions.push(inArray(applications.ownerId, f.ownerIds));
    if (f.status?.length) conditions.push(inArray(applications.status, f.status));
    if (f.tagIds?.length) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM ${candidateTags} ct WHERE ct.candidate_id = ${applications.candidateId} AND ct.tag_id IN (${sql.join(
          f.tagIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}))`,
      );
    }
    if (f.q?.trim()) {
      const needle = `%${escapeLike(f.q.trim().toLowerCase())}%`;
      conditions.push(
        sql`public.tf_candidate_search(${candidates.firstName}, ${candidates.lastName}, ${candidates.email}::text, ${candidates.headline}) LIKE public.tf_unaccent(${needle})`,
      );
    }
    return and(...conditions)!;
  }

  private async cards(
    tx: Tx,
    jobId: string,
    filters: ApplicationFilters,
    cursor: string | undefined,
    limit: number,
  ): Promise<Page<ApplicationCardDto>> {
    // Ordre FIFO dans l'étape : la candidature qui attend depuis le plus longtemps en premier.
    const after = decodeCursor(cursor, ['at', 'id'] as const);
    const where = and(
      this.filterConditions(jobId, filters),
      after
        ? or(
            gt(applications.stageEnteredAt, new Date(after.at)),
            and(eq(applications.stageEnteredAt, new Date(after.at)), gt(applications.id, after.id)),
          )
        : undefined,
    );
    const rows = await this.cardQuery(tx)
      .where(where)
      .orderBy(asc(applications.stageEnteredAt), asc(applications.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const tagMap = await this.tagsFor(tx, page.map((r) => r.candidateId));
    const items = page.map((r) => this.toCard(r, tagMap.get(r.candidateId) ?? []));
    const last = page.at(-1);
    return {
      items,
      nextCursor: rows.length > limit && last ? encodeCursor({ at: last.stageEnteredAt.toISOString(), id: last.id }) : null,
    };
  }

  async card(tx: Tx, applicationId: string): Promise<ApplicationCardDto> {
    const [row] = await this.cardQuery(tx).where(eq(applications.id, applicationId));
    if (!row) throw Errors.notFound();
    const tagMap = await this.tagsFor(tx, [row.candidateId]);
    return this.toCard(row, tagMap.get(row.candidateId) ?? []);
  }

  private cardQuery(tx: Tx) {
    return tx
      .select({
        id: applications.id,
        candidateId: applications.candidateId,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        headline: candidates.headline,
        city: candidates.city,
        stageId: applications.currentStageId,
        status: applications.status,
        source: sources.name,
        ownerId: applications.ownerId,
        ownerName: ownerUser.name,
        appliedAt: applications.appliedAt,
        stageEnteredAt: applications.stageEnteredAt,
        version: applications.version,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .leftJoin(sources, eq(sources.id, applications.sourceId))
      .leftJoin(ownerUser, eq(ownerUser.id, applications.ownerId))
      .$dynamic();
  }

  private async tagsFor(tx: Tx, candidateIds: string[]): Promise<Map<string, TagDto[]>> {
    const map = new Map<string, TagDto[]>();
    if (candidateIds.length === 0) return map;
    const rows = await tx
      .select({ candidateId: candidateTags.candidateId, id: tags.id, label: tags.label })
      .from(candidateTags)
      .innerJoin(tags, eq(tags.id, candidateTags.tagId))
      .where(inArray(candidateTags.candidateId, candidateIds))
      .orderBy(asc(tags.label));
    for (const r of rows) {
      const list = map.get(r.candidateId) ?? [];
      list.push({ id: r.id, label: r.label });
      map.set(r.candidateId, list);
    }
    return map;
  }

  private toCard(r: Awaited<ReturnType<ReturnType<PipelineService['cardQuery']>['execute']>>[number], tagList: TagDto[]): ApplicationCardDto {
    return {
      id: r.id,
      candidateId: r.candidateId,
      candidateName: `${r.firstName} ${r.lastName}`,
      headline: r.headline,
      city: r.city,
      stageId: r.stageId,
      status: r.status,
      source: r.source,
      owner: r.ownerId && r.ownerName ? { id: r.ownerId, name: r.ownerName } : null,
      appliedAt: r.appliedAt.toISOString(),
      stageEnteredAt: r.stageEnteredAt.toISOString(),
      tags: tagList,
      version: r.version,
    };
  }
}
