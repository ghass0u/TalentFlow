import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  REJECTION_REASONS,
  WITHDRAWAL_REASONS,
  type CandidateApplicationDto,
  type CandidateDto,
  type CandidateSummaryDto,
  type CreateCandidateInput,
  type DuplicateMatchDto,
  type Page,
  type TagDto,
  type TimelineEventDto,
  type UpdateCandidateInput,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, isUniqueViolation, type Tx } from '../db/db.service';
import {
  applicationStageHistory,
  applications,
  auditEvents,
  candidateDocuments,
  candidatePrivacyRecords,
  candidateTags,
  candidates,
  jobStages,
  jobs,
  sources,
  tags,
  users,
} from '../db/schema';
import { RecruitingAccess } from './access';
import { ApplicationFactory } from './application-factory';
import { DocumentsService, toDocumentDto, type PreparedFile } from './documents.service';
import { toStageDto } from './jobs.service';
import { decodeCursor, encodeCursor, escapeLike } from './pagination';

const actor = alias(users, 'actor');
const fromStage = alias(jobStages, 'from_stage');
const toStage = alias(jobStages, 'to_stage');

/** Délai pour informer une personne dont les données ont été obtenues indirectement (RGPD art. 14). */
const INDIRECT_INFO_DELAY_MS = 30 * 86_400_000;

const duplicateEmail = (candidateId: string) =>
  new AppError(409, 'DUPLICATE_CANDIDATE', 'Un profil existe déjà avec cette adresse email.', { email: ['Adresse déjà utilisée par un profil'] }, {
    candidateId,
  });

export function normalizeTag(label: string): string {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export interface CandidateFilters {
  q?: string;
  tagIds?: string[];
  sourceIds?: string[];
  jobIds?: string[];
}

const FIELD_LABELS: Record<string, string> = {
  firstName: 'prénom',
  lastName: 'nom',
  email: 'email',
  phone: 'téléphone',
  headline: 'intitulé',
  city: 'ville',
  country: 'pays',
  linkedinUrl: 'lien LinkedIn',
};

@Injectable()
export class CandidatesService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly applicationFactory: ApplicationFactory,
    private readonly documents: DocumentsService,
  ) {}

  /** Recherche (US-04.1) : AND entre familles de filtres, OR à l'intérieur d'une famille. */
  async search(
    auth: AuthContext,
    filters: CandidateFilters,
    cursor: string | undefined,
    limit: number,
  ): Promise<Page<CandidateSummaryDto>> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const before = decodeCursor(cursor, ['id'] as const);
      const conditions: (SQL | undefined)[] = [this.access.candidateScope(auth)];
      if (filters.q?.trim()) {
        const needle = `%${escapeLike(filters.q.trim().toLowerCase())}%`;
        conditions.push(
          sql`public.tf_candidate_search(${candidates.firstName}, ${candidates.lastName}, ${candidates.email}::text, ${candidates.headline}) LIKE public.tf_unaccent(${needle})`,
        );
      }
      if (filters.tagIds?.length) {
        conditions.push(
          sql`EXISTS (SELECT 1 FROM ${candidateTags} ct WHERE ct.candidate_id = ${candidates.id} AND ct.tag_id IN (${idList(filters.tagIds)}))`,
        );
      }
      const appFilters: SQL[] = [];
      if (filters.sourceIds?.length) appFilters.push(sql`a.source_id IN (${idList(filters.sourceIds)})`);
      if (filters.jobIds?.length) appFilters.push(sql`a.job_id IN (${idList(filters.jobIds)})`);
      if (appFilters.length) {
        // Un Hiring Manager ne filtre que sur ses propres offres : pas de fuite par compteur.
        const hmScope = this.access.isTenantWide(auth) ? sql`` : sql` AND j.hiring_manager_id = ${auth.userId}`;
        conditions.push(
          sql`EXISTS (SELECT 1 FROM ${applications} a JOIN ${jobs} j ON j.id = a.job_id WHERE a.candidate_id = ${candidates.id} AND ${sql.join(appFilters, sql` AND `)}${hmScope})`,
        );
      }
      if (before) conditions.push(lt(candidates.id, before.id));

      const rows = await tx
        .select({
          candidate: candidates,
          applicationsCount: this.access.isTenantWide(auth)
            ? sql<number>`(SELECT count(*)::int FROM ${applications} a WHERE a.candidate_id = "candidates"."id" AND a.archived_at IS NULL)`
            : sql<number>`(SELECT count(*)::int FROM ${applications} a JOIN ${jobs} j ON j.id = a.job_id WHERE a.candidate_id = "candidates"."id" AND a.archived_at IS NULL AND j.hiring_manager_id = ${auth.userId})`,
        })
        .from(candidates)
        .where(and(...conditions))
        .orderBy(desc(candidates.id))
        .limit(limit + 1);

      const page = rows.slice(0, limit);
      const tagMap = await this.tagsFor(tx, page.map((r) => r.candidate.id));
      const showContact = this.access.seesContactDetails(auth);
      return {
        items: page.map(({ candidate: c, applicationsCount }) => ({
          id: c.id,
          firstName: c.firstName,
          lastName: c.lastName,
          ...(showContact ? { email: c.email } : {}),
          headline: c.headline,
          city: c.city,
          tags: tagMap.get(c.id) ?? [],
          applicationsCount,
          lastActivityAt: c.updatedAt.toISOString(),
        })),
        nextCursor: rows.length > limit ? encodeCursor({ id: page.at(-1)!.candidate.id }) : null,
      };
    });
  }

  async get(auth: AuthContext, candidateId: string): Promise<CandidateDto> {
    return this.db.withTenant(auth.tenantId, (tx) => this.loadDto(tx, auth, candidateId));
  }

  /** Doublons potentiels (US-03.2) : même email, ou même nom normalisé. Jamais de fusion automatique. */
  async findDuplicates(
    auth: AuthContext,
    input: { email?: string | null; firstName?: string; lastName?: string },
    excludeId?: string,
  ): Promise<DuplicateMatchDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const matchers: SQL[] = [];
      if (input.email) matchers.push(sql`${candidates.email} = ${input.email}`);
      if (input.firstName?.trim() && input.lastName?.trim()) {
        matchers.push(
          sql`lower(public.tf_unaccent(${candidates.firstName} || ' ' || ${candidates.lastName})) = lower(public.tf_unaccent(${`${input.firstName.trim()} ${input.lastName.trim()}`}))`,
        );
      }
      if (matchers.length === 0) return [];
      const rows = await tx
        .select()
        .from(candidates)
        .where(and(this.access.candidateScope(auth), or(...matchers), excludeId ? ne(candidates.id, excludeId) : undefined))
        .limit(10);
      const showContact = this.access.seesContactDetails(auth);
      return rows.map((c) => ({
        id: c.id,
        name: `${c.firstName} ${c.lastName}`,
        ...(showContact ? { email: c.email } : {}),
        headline: c.headline,
        match: input.email && c.email === input.email ? ('email' as const) : ('name' as const),
      }));
    });
  }

  /** Ajout manuel (US-03.2), avec CV facultatif déjà validé et analysé. */
  async create(
    auth: AuthContext,
    input: CreateCandidateInput,
    cv: PreparedFile | null,
    requestId: string | null,
  ): Promise<CandidateDto> {
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        if (input.email) {
          const [existing] = await tx
            .select({ id: candidates.id })
            .from(candidates)
            .where(and(eq(candidates.email, input.email), isNull(candidates.mergedIntoId)));
          if (existing) throw duplicateEmail(existing.id);
        }
        const [source] = await tx.select().from(sources).where(eq(sources.id, input.sourceId));
        if (!source) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', { sourceId: ['Source inconnue'] });
        }
        if (input.jobId) await this.access.getJob(tx, auth, input.jobId);

        const id = newId();
        await tx.insert(candidates).values({
          id,
          tenantId: auth.tenantId,
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email ?? null,
          phone: input.phone ?? null,
          headline: input.headline ?? null,
          city: input.city ?? null,
          country: input.country ?? null,
          linkedinUrl: input.linkedinUrl ?? null,
          createdBy: auth.userId,
        });
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'candidate.created',
          resourceType: 'candidate',
          resourceId: id,
          metadata: { via: 'manual', sourceKey: source.key },
          requestId,
        });

        let applicationId: string | null = null;
        if (input.jobId) {
          applicationId = await this.applicationFactory.create(tx, {
            tenantId: auth.tenantId,
            candidateId: id,
            jobId: input.jobId,
            sourceId: source.id,
            ownerId: auth.userId,
            actorId: auth.userId,
            requestId,
          });
        }

        const now = new Date();
        await tx.insert(candidatePrivacyRecords).values({
          id: newId(),
          tenantId: auth.tenantId,
          candidateId: id,
          applicationId,
          collectionSource: source.key,
          infoStatus: input.privacyInfoStatus,
          noticeAt: input.privacyInfoStatus === 'informed' ? now : null,
          infoDueAt: input.privacyInfoStatus === 'to_inform' ? new Date(now.getTime() + INDIRECT_INFO_DELAY_MS) : null,
          createdBy: auth.userId,
        });

        if (cv) {
          await this.documents.attach(tx, { tenantId: auth.tenantId, candidateId: id, applicationId, uploadedBy: auth.userId, file: cv });
        }
        return this.loadDto(tx, auth, id);
      });
    } catch (err) {
      if (isUniqueViolation(err, 'candidates_tenant_email_uq')) {
        throw new AppError(409, 'DUPLICATE_CANDIDATE', 'Un profil existe déjà avec cette adresse email.', {
          email: ['Adresse déjà utilisée par un profil'],
        });
      }
      throw err;
    }
  }

  /** Mise à jour (US-04.2) avec verrou optimiste : pas d'écrasement silencieux. */
  async update(auth: AuthContext, candidateId: string, input: UpdateCandidateInput, requestId: string | null): Promise<CandidateDto> {
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        const current = await this.access.getCandidate(tx, auth, candidateId, { forUpdate: true });
        if (current.version !== input.version) throw Errors.conflict({ version: current.version });

        const { version: _v, ...changes } = input;
        const changed = Object.entries(changes).filter(
          ([k, v]) => v !== undefined && (current as Record<string, unknown>)[k] !== v,
        );
        if (changed.length === 0) return this.loadDto(tx, auth, candidateId);

        if (changes.email && changes.email !== current.email) {
          const [other] = await tx
            .select({ id: candidates.id })
            .from(candidates)
            .where(and(eq(candidates.email, changes.email), isNull(candidates.mergedIntoId), ne(candidates.id, candidateId)));
          if (other) throw duplicateEmail(other.id);
        }

        await tx
          .update(candidates)
          .set({ ...Object.fromEntries(changed), version: current.version + 1, updatedAt: new Date() })
          .where(eq(candidates.id, candidateId));
        // Historique : acteur, date et champs modifiés, sans les valeurs (minimisation).
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'candidate.updated',
          resourceType: 'candidate',
          resourceId: candidateId,
          metadata: { fields: changed.map(([k]) => k) },
          requestId,
        });
        return this.loadDto(tx, auth, candidateId);
      });
    } catch (err) {
      if (isUniqueViolation(err, 'candidates_tenant_email_uq')) {
        throw new AppError(409, 'DUPLICATE_CANDIDATE', 'Un profil existe déjà avec cette adresse email.', {
          email: ['Adresse déjà utilisée par un profil'],
        });
      }
      throw err;
    }
  }

  async addApplication(
    auth: AuthContext,
    candidateId: string,
    input: { jobId: string; sourceId: string },
    requestId: string | null,
  ): Promise<CandidateDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getCandidate(tx, auth, candidateId);
      await this.access.getJob(tx, auth, input.jobId);
      const [source] = await tx.select({ id: sources.id }).from(sources).where(eq(sources.id, input.sourceId));
      if (!source) throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', { sourceId: ['Source inconnue'] });
      await this.applicationFactory.create(tx, {
        tenantId: auth.tenantId,
        candidateId,
        jobId: input.jobId,
        sourceId: source.id,
        ownerId: auth.userId,
        actorId: auth.userId,
        requestId,
      });
      return this.loadDto(tx, auth, candidateId);
    });
  }

  async listTags(auth: AuthContext): Promise<TagDto[]> {
    return this.db.withTenant(auth.tenantId, (tx) =>
      tx.select({ id: tags.id, label: tags.label }).from(tags).orderBy(asc(tags.label)),
    );
  }

  async addTag(auth: AuthContext, candidateId: string, label: string): Promise<TagDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getCandidate(tx, auth, candidateId);
      const normalized = normalizeTag(label);
      await tx
        .insert(tags)
        .values({ id: newId(), tenantId: auth.tenantId, label: label.trim(), normalized })
        .onConflictDoNothing({ target: [tags.tenantId, tags.normalized] });
      const [tag] = await tx.select().from(tags).where(eq(tags.normalized, normalized));
      await tx
        .insert(candidateTags)
        .values({ tenantId: auth.tenantId, candidateId, tagId: tag!.id })
        .onConflictDoNothing();
      return (await this.tagsFor(tx, [candidateId])).get(candidateId) ?? [];
    });
  }

  async removeTag(auth: AuthContext, candidateId: string, tagId: string): Promise<TagDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getCandidate(tx, auth, candidateId);
      await tx.delete(candidateTags).where(and(eq(candidateTags.candidateId, candidateId), eq(candidateTags.tagId, tagId)));
      return (await this.tagsFor(tx, [candidateId])).get(candidateId) ?? [];
    });
  }

  /**
   * Fusion contrôlée (US-04.2) : le doublon est rattaché au profil conservé.
   * Candidatures, documents, tags et traces RGPD sont déplacés ; les champs vides du
   * profil conservé sont complétés. Le doublon reste en base, marqué fusionné, pour
   * l'audit et une éventuelle correction.
   */
  async merge(auth: AuthContext, keepId: string, duplicateId: string, requestId: string | null): Promise<CandidateDto> {
    if (keepId === duplicateId) throw new AppError(422, 'MERGE_INVALID', 'Choisissez deux profils différents.');
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const keep = await this.access.getCandidate(tx, auth, keepId, { forUpdate: true });
      const dup = await this.access.getCandidate(tx, auth, duplicateId, { forUpdate: true });

      const conflicts = await tx.execute<{ job_id: string }>(sql`
        SELECT a1.job_id FROM ${applications} a1 JOIN ${applications} a2 ON a1.job_id = a2.job_id
        WHERE a1.candidate_id = ${keepId} AND a2.candidate_id = ${duplicateId} AND a1.status = 'active' AND a2.status = 'active'`);
      if (conflicts.rows.length > 0) {
        throw new AppError(
          409,
          'MERGE_CONFLICT',
          'Les deux profils ont une candidature en cours sur la même offre. Clôturez-en une avant de fusionner.',
        );
      }

      const moved = await tx
        .update(applications)
        .set({ candidateId: keepId, updatedAt: new Date() })
        .where(eq(applications.candidateId, duplicateId))
        .returning({ id: applications.id });
      await tx.update(candidateDocuments).set({ candidateId: keepId }).where(eq(candidateDocuments.candidateId, duplicateId));
      await tx.update(candidatePrivacyRecords).set({ candidateId: keepId }).where(eq(candidatePrivacyRecords.candidateId, duplicateId));
      await tx.execute(sql`
        INSERT INTO ${candidateTags} (tenant_id, candidate_id, tag_id, created_at)
        SELECT tenant_id, ${keepId}, tag_id, created_at FROM ${candidateTags} WHERE candidate_id = ${duplicateId}
        ON CONFLICT DO NOTHING`);
      await tx.delete(candidateTags).where(eq(candidateTags.candidateId, duplicateId));

      const fill = Object.fromEntries(
        (['email', 'phone', 'headline', 'city', 'country', 'linkedinUrl'] as const)
          .filter((f) => keep[f] == null && dup[f] != null)
          .map((f) => [f, dup[f]]),
      );
      const now = new Date();
      // Le doublon libère son email avant que le profil conservé ne le reprenne (index unique).
      await tx.update(candidates).set({ mergedIntoId: keepId, version: dup.version + 1, updatedAt: now }).where(eq(candidates.id, duplicateId));
      await tx
        .update(candidates)
        .set({ ...fill, version: keep.version + 1, updatedAt: now })
        .where(eq(candidates.id, keepId));

      for (const [resourceId, role] of [
        [keepId, 'kept'],
        [duplicateId, 'merged'],
      ] as const) {
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'candidate.merged',
          resourceType: 'candidate',
          resourceId,
          metadata: { role, keptId: keepId, mergedId: duplicateId, movedApplications: moved.length, filledFields: Object.keys(fill) },
          requestId,
        });
      }
      return this.loadDto(tx, auth, keepId);
    });
  }

  // ─── Lecture détaillée ───────────────────────────────────────────────────────

  private async loadDto(tx: Tx, auth: AuthContext, candidateId: string): Promise<CandidateDto> {
    const c = await this.access.getCandidate(tx, auth, candidateId);
    const tenantWide = this.access.isTenantWide(auth);

    const appRows = await tx
      .select({ application: applications, job: jobs, stage: jobStages, source: sources.name })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
      .leftJoin(sources, eq(sources.id, applications.sourceId))
      .where(and(eq(applications.candidateId, candidateId), isNull(applications.archivedAt), this.access.jobScope(auth)))
      .orderBy(desc(applications.appliedAt));
    const visibleApplicationIds = appRows.map((r) => r.application.id);

    const [docs, tagMap, privacy, timeline] = await Promise.all([
      tx
        .select()
        .from(candidateDocuments)
        .where(
          and(
            eq(candidateDocuments.candidateId, candidateId),
            eq(candidateDocuments.scanStatus, 'clean'),
            // Données minimisées : un Hiring Manager ne voit que les CV liés à ses offres.
            tenantWide
              ? undefined
              : visibleApplicationIds.length
                ? inArray(candidateDocuments.applicationId, visibleApplicationIds)
                : sql`false`,
          ),
        )
        .orderBy(desc(candidateDocuments.createdAt)),
      this.tagsFor(tx, [candidateId]),
      tenantWide
        ? tx
            .select()
            .from(candidatePrivacyRecords)
            .where(eq(candidatePrivacyRecords.candidateId, candidateId))
            .orderBy(desc(candidatePrivacyRecords.createdAt))
            .limit(1)
        : Promise.resolve([]),
      this.timeline(tx, candidateId, visibleApplicationIds, tenantWide),
    ]);

    const applicationsDto: CandidateApplicationDto[] = appRows.map((r) => ({
      id: r.application.id,
      job: { id: r.job.id, title: r.job.title, status: r.job.status },
      stage: toStageDto(r.stage),
      status: r.application.status,
      source: r.source,
      appliedAt: r.application.appliedAt.toISOString(),
      closedAt: r.application.closedAt?.toISOString() ?? null,
      outcomeReason: r.application.outcomeReason,
      version: r.application.version,
    }));

    const p = privacy[0];
    return {
      id: c.id,
      firstName: c.firstName,
      lastName: c.lastName,
      ...(this.access.seesContactDetails(auth) ? { email: c.email, phone: c.phone } : {}),
      linkedinUrl: c.linkedinUrl,
      headline: c.headline,
      city: c.city,
      country: c.country,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      version: c.version,
      tags: tagMap.get(c.id) ?? [],
      documents: docs.map(toDocumentDto),
      applications: applicationsDto,
      timeline,
      privacy: p
        ? { status: p.infoStatus, noticeVersion: p.noticeVersion, source: p.collectionSource, poolConsent: p.poolConsent }
        : null,
      canEdit: tenantWide,
    };
  }

  /**
   * Timeline (US-08.2 en avance de phase, utile dès le Lot 1) : événements d'audit
   * du profil et transitions d'étape, limités aux candidatures visibles.
   */
  private async timeline(tx: Tx, candidateId: string, applicationIds: string[], tenantWide: boolean): Promise<TimelineEventDto[]> {
    const events: TimelineEventDto[] = [];

    if (applicationIds.length) {
      const history = await tx
        .select({
          id: applicationStageHistory.id,
          applicationId: applicationStageHistory.applicationId,
          at: applicationStageHistory.changedAt,
          reason: applicationStageHistory.reason,
          comment: applicationStageHistory.comment,
          actorId: applicationStageHistory.actorId,
          actorName: actor.name,
          from: fromStage.label,
          to: toStage.label,
          toCategory: toStage.category,
          jobTitle: jobs.title,
        })
        .from(applicationStageHistory)
        .innerJoin(applications, eq(applications.id, applicationStageHistory.applicationId))
        .innerJoin(jobs, eq(jobs.id, applications.jobId))
        .innerJoin(toStage, eq(toStage.id, applicationStageHistory.toStageId))
        .leftJoin(fromStage, eq(fromStage.id, applicationStageHistory.fromStageId))
        .leftJoin(actor, eq(actor.id, applicationStageHistory.actorId))
        .where(inArray(applicationStageHistory.applicationId, applicationIds));

      for (const h of history) {
        const reasonLabel =
          h.reason && (REJECTION_REASONS[h.reason as keyof typeof REJECTION_REASONS] ?? WITHDRAWAL_REASONS[h.reason as keyof typeof WITHDRAWAL_REASONS]);
        events.push({
          id: h.id,
          type: h.from ? 'stage.changed' : 'application.created',
          at: h.at.toISOString(),
          actor: h.actorId && h.actorName ? { id: h.actorId, name: h.actorName } : null,
          summary: h.from
            ? `${h.jobTitle} : ${h.from} → ${h.to}`
            : `Candidature à « ${h.jobTitle} »${h.actorId ? '' : ' via la page carrière'}`,
          detail: [reasonLabel, h.comment].filter(Boolean).join(' — ') || null,
          applicationId: h.applicationId,
        });
      }
    }

    if (tenantWide) {
      const audits = await tx
        .select({ id: auditEvents.id, action: auditEvents.action, at: auditEvents.createdAt, metadata: auditEvents.metadata, actorId: auditEvents.actorId, actorName: actor.name })
        .from(auditEvents)
        .leftJoin(actor, eq(actor.id, auditEvents.actorId))
        .where(
          or(
            and(eq(auditEvents.resourceType, 'candidate'), eq(auditEvents.resourceId, candidateId)),
            and(eq(auditEvents.action, 'document.uploaded'), sql`${auditEvents.metadata}->>'candidateId' = ${candidateId}`),
          ),
        );
      for (const a of audits) {
        const who = a.actorId && a.actorName ? { id: a.actorId, name: a.actorName } : null;
        const meta = a.metadata as { fields?: string[]; role?: string; movedApplications?: number };
        if (a.action === 'candidate.created') {
          events.push({ id: a.id, type: 'candidate.created', at: a.at.toISOString(), actor: who, summary: 'Profil créé' });
        } else if (a.action === 'candidate.updated') {
          const fields = (meta.fields ?? []).map((f) => FIELD_LABELS[f] ?? f).join(', ');
          events.push({ id: a.id, type: 'candidate.updated', at: a.at.toISOString(), actor: who, summary: `Profil modifié (${fields})` });
        } else if (a.action === 'document.uploaded') {
          events.push({ id: a.id, type: 'document.added', at: a.at.toISOString(), actor: who, summary: 'Document ajouté' });
        } else if (a.action === 'candidate.merged' && meta.role === 'kept') {
          events.push({
            id: a.id,
            type: 'candidate.merged',
            at: a.at.toISOString(),
            actor: who,
            summary: `Doublon fusionné dans ce profil (${meta.movedApplications ?? 0} candidature(s) rattachée(s))`,
          });
        }
      }
    }

    return events.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : y.id.localeCompare(x.id)));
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
    for (const r of rows) map.set(r.candidateId, [...(map.get(r.candidateId) ?? []), { id: r.id, label: r.label }]);
    return map;
  }
}

function idList(ids: string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}
