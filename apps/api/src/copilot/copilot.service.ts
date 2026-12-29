import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  AI_CATEGORIES,
  AI_NOTICE_HEADING,
  aiNoticeSection,
  can,
  normalizeCriterion,
  type AiAnalysisDto,
  type AiApplicationCopilotDto,
  type AiCategory,
  type AiCriterionReviewDto,
  type AiPipelineSummaryDto,
  type AiReviewInput,
  type AiSettingsDto,
  type AiSettingsInput,
  type ScorecardCriterion,
  type StaleReason,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type DbExecutor, type Tx } from '../db/db.service';
import {
  aiAnalysisRuns,
  aiReviews,
  aiSettings,
  applications,
  candidateDocuments,
  candidatePrivacyRecords,
  candidates,
  documentTexts,
  privacyNotices,
  scorecardTemplates,
  users,
} from '../db/schema';
import { FileStorage } from '../files/storage.service';
import { OutboxProcessor } from '../outbox/outbox.processor';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from '../recruiting/access';
import { currentScorecardTemplate } from '../collaboration/defaults';
import { PrivacyService } from '../governance/privacy.service';
import { extractPages } from './extraction';
import { OutputBlocked, OutputInvalid, pseudonymize, validateScreening, type ScreeningOutput, type StoredEvidence } from './gateway';
import { AI_PROVIDER, approvedModel, modelLabel, type AiProvider, type ProviderCriterion } from './provider';

const MAX_PROVIDER_ATTEMPTS = 3;

export const ERROR_MESSAGES: Record<string, string> = {
  AI_OUTPUT_INVALID: 'La sortie du modèle était invalide après plusieurs essais : aucun résultat n’est publié.',
  AI_PROVIDER_ERROR: 'Le service d’analyse est indisponible. Le dossier reste consultable normalement.',
  AI_MODEL_NOT_APPROVED: 'La version du modèle n’est pas approuvée : aucun repli n’est effectué.',
  FORBIDDEN_FIELD: 'La sortie contenait un score ou une décision : elle a été bloquée.',
  SENSITIVE_INFERENCE: 'La sortie contenait une inférence sur une donnée personnelle sensible : elle a été bloquée.',
};

type Run = typeof aiAnalysisRuns.$inferSelect;

/** Critères examinés par le Copilot : ceux de la grille d'évaluation de l'offre (source unique). */
export function providerCriteria(criteria: unknown): ProviderCriterion[] {
  return (criteria as ScorecardCriterion[]).map(normalizeCriterion);
}

/**
 * Copilot — lecture assistée des dossiers (Module A) et gouvernance (EP-AI-06).
 * Aucune sortie ne modifie le pipeline, ne trie ni n'envoie de message.
 */
@Injectable()
export class CopilotService implements OnModuleInit {
  private readonly logger = new Logger(CopilotService.name);

  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly processor: OutboxProcessor,
    private readonly storage: FileStorage,
    private readonly privacy: PrivacyService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
  ) {}

  onModuleInit() {
    this.processor.register('ai.screen', async (_tx, tenantId, message) => {
      if (message.type === 'ai.screen' && tenantId) await this.process(tenantId, message.payload.runId);
    });
    this.processor.register('document.extract', async (_tx, tenantId, message) => {
      if (message.type !== 'document.extract' || !tenantId) return;
      await this.db.withTenant(tenantId, async (tx) => {
        const [doc] = await tx.select().from(candidateDocuments).where(eq(candidateDocuments.id, message.payload.documentId));
        if (doc) await this.textFor(tx, doc);
      });
    });
  }

  get model() {
    return approvedModel(this.provider.model);
  }

  // ─── Paramètres ────────────────────────────────────────────────────────────

  async loadSettings(tx: DbExecutor, tenantId: string) {
    const [row] = await tx.select().from(aiSettings).where(eq(aiSettings.tenantId, tenantId));
    return row ?? null;
  }

  private settingsDto(row: typeof aiSettings.$inferSelect | null): AiSettingsDto {
    const model = this.model ?? {
      ...this.provider.model,
      region: 'inconnue',
      approvedAt: '',
      evaluationSuite: '',
      promptVersions: { screening: '', guide: '', rejection: '' },
      simulated: false,
    };
    return {
      enabled: row?.enabled ?? false,
      missingNoticePolicy: row?.missingNoticePolicy ?? 'review',
      aiNoticeVersion: row?.aiNoticeVersion ?? null,
      model,
      version: row?.version ?? 0,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  async settings(auth: AuthContext): Promise<AiSettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => this.settingsDto(await this.loadSettings(tx, auth.tenantId)));
  }

  async updateSettings(auth: AuthContext, input: AiSettingsInput, requestId: string | null): Promise<AiSettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await tx.insert(aiSettings).values({ tenantId: auth.tenantId }).onConflictDoNothing();
      const [row] = await tx.select().from(aiSettings).where(eq(aiSettings.tenantId, auth.tenantId)).for('update');
      if (row!.version !== input.expectedVersion) {
        throw new AppError(409, 'VERSION_CONFLICT', 'Ces paramètres ont été modifiés entre-temps. Rechargez la page.');
      }
      if (input.enabled && row!.aiNoticeVersion === null) {
        throw new AppError(409, 'AI_NOTICE_REQUIRED', 'Publiez d’abord la mention IA dans la notice candidat : les personnes doivent être informées avant toute analyse.');
      }
      if (input.enabled && !this.model) {
        throw new AppError(409, 'AI_MODEL_NOT_APPROVED', ERROR_MESSAGES.AI_MODEL_NOT_APPROVED!);
      }
      const [updated] = await tx
        .update(aiSettings)
        .set({ enabled: input.enabled, missingNoticePolicy: input.missingNoticePolicy, version: row!.version + 1, updatedBy: auth.userId, updatedAt: new Date() })
        .where(eq(aiSettings.tenantId, auth.tenantId))
        .returning();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.settings.updated',
        resourceType: 'ai_settings',
        resourceId: null,
        metadata: { enabled: input.enabled, missingNoticePolicy: input.missingNoticePolicy },
        requestId,
      });
      return this.settingsDto(updated!);
    });
  }

  /**
   * Publie une nouvelle version de la notice candidat avec la mention IA
   * (US-AI-06.1). Les candidatures déjà reçues gardent leur version.
   */
  async publishAiNotice(auth: AuthContext, requestId: string | null): Promise<AiSettingsDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`notice:${auth.tenantId}`}))`);
      const current = await this.privacy.currentNotice(tx, auth.tenantId, await this.privacy.orgName(tx, auth.tenantId));
      let version = current.version;
      if (current.isDefault || !current.body.includes(AI_NOTICE_HEADING)) {
        version = current.version + 1;
        const body = `${current.body.trim()}\n\n${aiNoticeSection(await this.privacy.orgName(tx, auth.tenantId))}`;
        await tx.insert(privacyNotices).values({ id: newId(), tenantId: auth.tenantId, version, body, publishedBy: auth.userId });
        await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'privacy_notice.published', resourceType: 'privacy_notice', resourceId: null, metadata: { version, ai: true }, requestId });
      }
      await tx.insert(aiSettings).values({ tenantId: auth.tenantId }).onConflictDoNothing();
      const [row] = await tx
        .update(aiSettings)
        .set({ aiNoticeVersion: version, version: sql`${aiSettings.version} + 1`, updatedBy: auth.userId, updatedAt: new Date() })
        .where(eq(aiSettings.tenantId, auth.tenantId))
        .returning();
      await this.audit.record(tx, { tenantId: auth.tenantId, actorId: auth.userId, action: 'ai.notice.published', resourceType: 'ai_settings', resourceId: null, metadata: { noticeVersion: version }, requestId });
      return this.settingsDto(row!);
    });
  }

  /** La personne a-t-elle reçu une notice contenant la mention IA ? */
  private async noticeCovers(tx: Tx, candidateId: string, aiNoticeVersion: number | null): Promise<boolean> {
    if (aiNoticeVersion === null) return false;
    const records = await tx
      .select({ status: candidatePrivacyRecords.infoStatus, version: candidatePrivacyRecords.noticeVersion })
      .from(candidatePrivacyRecords)
      .where(eq(candidatePrivacyRecords.candidateId, candidateId))
      .orderBy(desc(candidatePrivacyRecords.createdAt));
    return records.some((r) => r.status === 'informed' && /^v\d+$/.test(r.version ?? '') && Number(r.version!.slice(1)) >= aiNoticeVersion);
  }

  // ─── Documents ─────────────────────────────────────────────────────────────

  /** Texte extrait d'un document (mis en cache selon l'empreinte du fichier). */
  async textFor(tx: Tx, doc: typeof candidateDocuments.$inferSelect): Promise<{ status: string; pages: string[] }> {
    const [cached] = await tx.select().from(documentTexts).where(eq(documentTexts.documentId, doc.id));
    if (cached && cached.checksum === doc.checksum) return { status: cached.status, pages: cached.pages };
    let result: { status: 'ok' | 'empty' | 'failed' | 'unsupported'; pages: string[] };
    try {
      result = await extractPages(await this.storage.readBuffer(doc.storageKey), doc.mimeType);
    } catch {
      result = { status: 'failed', pages: [] };
    }
    await tx
      .insert(documentTexts)
      .values({ documentId: doc.id, tenantId: doc.tenantId, checksum: doc.checksum, status: result.status, pages: result.pages })
      .onConflictDoUpdate({ target: documentTexts.documentId, set: { checksum: doc.checksum, status: result.status, pages: result.pages, extractedAt: new Date() } });
    return result;
  }

  private async documentsOf(tx: Tx, candidateId: string) {
    return tx
      .select()
      .from(candidateDocuments)
      .where(and(eq(candidateDocuments.candidateId, candidateId), eq(candidateDocuments.scanStatus, 'clean')))
      .orderBy(candidateDocuments.createdAt);
  }

  // ─── Analyse (US-AI-02.1) ──────────────────────────────────────────────────

  async requestScreening(auth: AuthContext, applicationId: string, requestId: string | null): Promise<AiApplicationCopilotDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { application, job } = await this.access.getApplication(tx, auth, applicationId, { forUpdate: true });
      const settings = await this.loadSettings(tx, auth.tenantId);
      if (!settings?.enabled) throw new AppError(409, 'AI_DISABLED', 'Le Copilot n’est pas activé pour cet espace.');
      const model = this.model;
      if (!model) throw new AppError(503, 'AI_MODEL_NOT_APPROVED', ERROR_MESSAGES.AI_MODEL_NOT_APPROVED!);
      const [candidate] = await tx.select().from(candidates).where(eq(candidates.id, application.candidateId));
      if (candidate!.restrictedAt) {
        throw new AppError(409, 'AI_RESTRICTED', 'Le traitement de ce dossier est limité à la demande de la personne : aucune analyse n’est possible.');
      }
      const covered = await this.noticeCovers(tx, candidate!.id, settings.aiNoticeVersion);
      if (!covered && settings.missingNoticePolicy === 'block') {
        throw new AppError(409, 'AI_NOTICE_MISSING', 'La personne n’a pas encore reçu la mention IA de la notice : envoyez-lui la notice avant l’analyse.');
      }
      const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
      const criteria = providerCriteria(template.criteria);
      if (!criteria.some((c) => c.stage !== 'interview')) {
        throw new AppError(422, 'AI_NO_CRITERIA', 'Aucun critère de la grille n’est examiné à la lecture du dossier : complétez la grille de l’offre.');
      }
      // Doublon (double clic, deux onglets) : l'analyse en cours est réutilisée.
      const [active] = await tx
        .select({ id: aiAnalysisRuns.id })
        .from(aiAnalysisRuns)
        .where(and(eq(aiAnalysisRuns.applicationId, applicationId), inArray(aiAnalysisRuns.status, ['queued', 'processing'])));
      if (active) return;
      const id = newId();
      await tx.insert(aiAnalysisRuns).values({
        id,
        tenantId: auth.tenantId,
        applicationId,
        jobId: job.id,
        templateId: template.id,
        criteriaVersion: template.version,
        provider: model.provider,
        modelVersion: modelLabel(model),
        promptVersion: model.promptVersions.screening,
        status: 'queued',
        limitations: covered ? [] : ['La personne n’a pas encore reçu la mention IA de la notice : analyse à signaler pour revue DPO.'],
        requestedBy: auth.userId,
      });
      await this.outbox.enqueue(tx, auth.tenantId, { type: 'ai.screen', payload: { runId: id } });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.screening.requested',
        resourceType: 'ai_analysis',
        resourceId: id,
        metadata: { applicationId, criteriaVersion: template.version, modelVersion: modelLabel(model), noticeCovered: covered },
        requestId,
      });
    });
    return this.forApplication(auth, applicationId);
  }

  /** Traitement asynchrone : préparation, appel du modèle hors transaction, validation et enregistrement. */
  async process(tenantId: string, runId: string): Promise<void> {
    const prepared = await this.db.withTenant(tenantId, async (tx) => {
      const [run] = await tx.select().from(aiAnalysisRuns).where(eq(aiAnalysisRuns.id, runId)).for('update');
      if (!run || !['queued', 'processing'].includes(run.status) || run.attempts >= MAX_PROVIDER_ATTEMPTS) return null;
      await tx.update(aiAnalysisRuns).set({ status: 'processing', attempts: run.attempts + 1 }).where(eq(aiAnalysisRuns.id, runId));
      const [app] = await tx
        .select({ candidate: candidates })
        .from(applications)
        .innerJoin(candidates, eq(candidates.id, applications.candidateId))
        .where(eq(applications.id, run.applicationId));
      const [template] = await tx.select().from(scorecardTemplates).where(eq(scorecardTemplates.id, run.templateId));
      const docs = await this.documentsOf(tx, app!.candidate.id);
      const texts = [];
      for (const d of docs) texts.push({ doc: d, ...(await this.textFor(tx, d)) });
      const person = app!.candidate;
      return {
        run,
        criteria: providerCriteria(template!.criteria),
        documents: texts.map((t) => ({
          id: t.doc.id,
          pages: t.pages.map((p) => pseudonymize(p, person)),
        })),
        documentStates: texts.map((t) => ({ id: t.doc.id, checksum: t.doc.checksum, name: t.doc.filename, status: t.status, pages: t.pages.length })),
      };
    });
    if (!prepared) return;
    const { run, criteria, documents, documentStates } = prepared;

    let outcome:
      | { kind: 'ok'; result: ReturnType<typeof validateScreening> }
      | { kind: 'blocked'; code: string; detail: string }
      | { kind: 'failed'; code: string };
    if (!approvedModel(this.provider.model) || modelLabel(this.provider.model) !== run.modelVersion) {
      outcome = { kind: 'failed', code: 'AI_MODEL_NOT_APPROVED' };
    } else {
      outcome = { kind: 'failed', code: 'AI_OUTPUT_INVALID' };
      for (let attempt = 1; attempt <= MAX_PROVIDER_ATTEMPTS; attempt++) {
        try {
          const raw = await this.provider.screen({ promptVersion: run.promptVersion, criteria, documents });
          outcome = { kind: 'ok', result: validateScreening(raw, criteria, documents) };
          break;
        } catch (err) {
          if (err instanceof OutputBlocked) {
            outcome = { kind: 'blocked', code: err.code, detail: err.detail };
            break;
          }
          outcome = { kind: 'failed', code: err instanceof OutputInvalid ? 'AI_OUTPUT_INVALID' : 'AI_PROVIDER_ERROR' };
          this.logger.warn(`Analyse ${runId} : tentative ${attempt} échouée (${outcome.code})`);
        }
      }
    }

    await this.db.withTenant(tenantId, async (tx) => {
      const [current] = await tx.select().from(aiAnalysisRuns).where(eq(aiAnalysisRuns.id, runId)).for('update');
      if (!current || current.status !== 'processing') return;
      const now = new Date();
      const base = { documents: documentStates, completedAt: now };
      if (outcome.kind === 'ok') {
        const limitations = [...current.limitations, ...outcome.result.limitations];
        for (const d of documentStates) {
          if (d.status === 'empty') limitations.push(`« ${d.name} » ne contient pas de texte exploitable (document scanné ?).`);
          if (d.status === 'failed') limitations.push(`« ${d.name} » n’a pas pu être lu (fichier protégé ou endommagé).`);
          if (d.status === 'unsupported') limitations.push(`« ${d.name} » n’est pas dans un format analysable.`);
        }
        await tx
          .update(aiAnalysisRuns)
          .set({ ...base, status: 'ready_for_review', category: outcome.result.category, output: outcome.result.output, limitations })
          .where(eq(aiAnalysisRuns.id, runId));
        await this.audit.record(tx, {
          tenantId,
          actorId: null,
          action: 'ai.screening.completed',
          resourceType: 'ai_analysis',
          resourceId: runId,
          metadata: { applicationId: run.applicationId, category: outcome.result.category, modelVersion: run.modelVersion, promptVersion: run.promptVersion, criteriaVersion: run.criteriaVersion, documents: documentStates.length },
        });
      } else if (outcome.kind === 'blocked') {
        await tx.update(aiAnalysisRuns).set({ ...base, status: 'blocked_by_policy', errorCode: outcome.code }).where(eq(aiAnalysisRuns.id, runId));
        // Événement de sécurité (US-AI-07.2) : le contenu bloqué n'est ni stocké ni journalisé.
        await this.audit.record(tx, {
          tenantId,
          actorId: null,
          action: 'ai.output.blocked',
          resourceType: 'ai_analysis',
          resourceId: runId,
          metadata: { applicationId: run.applicationId, reason: outcome.code, modelVersion: run.modelVersion, promptVersion: run.promptVersion },
        });
      } else {
        await tx.update(aiAnalysisRuns).set({ ...base, status: 'failed', errorCode: outcome.code }).where(eq(aiAnalysisRuns.id, runId));
        await this.audit.record(tx, {
          tenantId,
          actorId: null,
          action: 'ai.screening.failed',
          resourceType: 'ai_analysis',
          resourceId: runId,
          metadata: { applicationId: run.applicationId, errorCode: outcome.code, modelVersion: run.modelVersion },
        });
      }
    });
  }

  // ─── Lecture ───────────────────────────────────────────────────────────────

  async forApplication(auth: AuthContext, applicationId: string): Promise<AiApplicationCopilotDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { application, job } = await this.access.getApplication(tx, auth, applicationId);
      const settings = await this.loadSettings(tx, auth.tenantId);
      const enabled = !!settings?.enabled;
      const permissions = {
        run: enabled && can(auth.role, 'ai.screening.run'),
        review: enabled && can(auth.role, 'ai.screening.review'),
        guides: enabled && can(auth.role, 'ai.guides.manage'),
        rejection: enabled && can(auth.role, 'ai.rejections.manage'),
      };
      const blockers: string[] = [];
      const warnings: string[] = [];
      if (!enabled) blockers.push('Le Copilot n’est pas activé pour cet espace.');
      const [candidate] = await tx.select().from(candidates).where(eq(candidates.id, application.candidateId));
      if (candidate!.restrictedAt) blockers.push('Traitement limité à la demande de la personne : aucune analyse n’est possible.');
      const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
      if (!providerCriteria(template.criteria).some((c) => c.stage !== 'interview')) {
        blockers.push('Aucun critère de la grille n’est examiné à la lecture du dossier.');
      }
      if (enabled && !(await this.noticeCovers(tx, candidate!.id, settings!.aiNoticeVersion))) {
        if (settings!.missingNoticePolicy === 'block') blockers.push('La personne n’a pas encore reçu la mention IA de la notice.');
        else warnings.push('La personne n’a pas encore reçu la mention IA de la notice : l’analyse sera signalée pour revue DPO.');
      }
      const docs = await this.documentsOf(tx, candidate!.id);
      if (docs.length === 0) warnings.push('Aucun document : l’analyse signalera un dossier incomplet.');

      const runs = await tx.select().from(aiAnalysisRuns).where(eq(aiAnalysisRuns.applicationId, applicationId)).orderBy(desc(aiAnalysisRuns.createdAt));
      const docStates = docs.map((d) => ({ id: d.id, checksum: d.checksum }));
      const current = runs[0] ? await this.analysisDto(tx, runs[0], template.version, docStates) : null;
      return {
        enabled,
        blockers,
        warnings,
        current,
        history: runs.map((r) => ({
          id: r.id,
          status: r.status,
          category: r.category,
          createdAt: r.createdAt.toISOString(),
          criteriaVersion: r.criteriaVersion,
          stale: this.staleReasons(r, template.version, docStates).length > 0,
        })),
        permissions,
      };
    });
  }

  async getRun(auth: AuthContext, runId: string): Promise<AiAnalysisDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [run] = await tx.select().from(aiAnalysisRuns).where(eq(aiAnalysisRuns.id, runId));
      if (!run) throw Errors.notFound();
      const { application, job } = await this.access.getApplication(tx, auth, run.applicationId);
      const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
      const docs = await this.documentsOf(tx, application.candidateId);
      return this.analysisDto(tx, run, template.version, docs.map((d) => ({ id: d.id, checksum: d.checksum })));
    });
  }

  staleReasons(run: Run, currentCriteriaVersion: number, docs: { id: string; checksum: string }[]): StaleReason[] {
    if (!['ready_for_review', 'reviewed'].includes(run.status)) return [];
    const reasons: StaleReason[] = [];
    if (currentCriteriaVersion !== run.criteriaVersion) reasons.push('criteria_changed');
    const before = new Set(run.documents.map((d) => `${d.id}:${d.checksum}`));
    const now = new Set(docs.map((d) => `${d.id}:${d.checksum}`));
    if (before.size !== now.size || [...now].some((k) => !before.has(k))) reasons.push('documents_changed');
    if (this.model && modelLabel(this.model) !== run.modelVersion) reasons.push('model_changed');
    return reasons;
  }

  private async analysisDto(tx: Tx, run: Run, currentCriteriaVersion: number, docs: { id: string; checksum: string }[]): Promise<AiAnalysisDto> {
    const [template] = await tx.select().from(scorecardTemplates).where(eq(scorecardTemplates.id, run.templateId));
    const criteria = new Map(providerCriteria(template!.criteria).map((c) => [c.key, c]));
    const reviewRows = await tx
      .select({ r: aiReviews, name: users.name })
      .from(aiReviews)
      .leftJoin(users, eq(users.id, aiReviews.reviewerId))
      .where(eq(aiReviews.runId, run.id))
      .orderBy(desc(aiReviews.createdAt));
    const names = new Map(run.documents.map((d) => [d.id, d.name]));
    const userNames = new Map<string, string>();
    for (const id of [run.requestedBy, run.reviewedBy].filter((v): v is string => !!v)) {
      const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, id));
      if (u) userNames.set(id, u.name);
    }
    const evidenceDto = (e: StoredEvidence) => ({ ...e, documentName: names.get(e.documentId) ?? null });
    const output = run.output as ScreeningOutput | null;
    const assessments = (output?.assessments ?? []).map((a) => {
      const c = criteria.get(a.criterionKey);
      const history: AiCriterionReviewDto[] = reviewRows
        .filter(({ r }) => r.criterionKey === a.criterionKey)
        .map(({ r, name }) => ({
          decision: r.decision,
          correction: r.correction,
          correctedStatus: (r.correctedStatus as AiCriterionReviewDto['correctedStatus']) ?? null,
          comment: r.comment,
          reviewer: name,
          at: r.createdAt.toISOString(),
        }));
      return {
        criterionKey: a.criterionKey,
        label: c?.label ?? a.criterionKey,
        required: c?.required ?? false,
        stage: c?.stage ?? 'both',
        evidenceStatus: a.evidenceStatus,
        observation: a.observation,
        evidence: a.evidence.map(evidenceDto),
        limitations: a.limitations,
        review: history[0] ?? null,
        history,
      };
    });
    const supportId = run.id.slice(-12);
    return {
      id: run.id,
      applicationId: run.applicationId,
      status: run.status,
      category: run.category,
      criteriaVersion: run.criteriaVersion,
      modelVersion: run.modelVersion,
      promptVersion: run.promptVersion,
      createdAt: run.createdAt.toISOString(),
      completedAt: run.completedAt?.toISOString() ?? null,
      requestedBy: run.requestedBy ? (userNames.get(run.requestedBy) ?? null) : null,
      summary: (output?.summary ?? []).map((s) => ({ text: s.text, criterionKey: s.criterionKey, evidence: s.evidence.map(evidenceDto) })),
      assessments,
      limitations: run.limitations,
      documents: run.documents.map((d) => ({ documentId: d.id, name: d.name, status: d.status as AiAnalysisDto['documents'][number]['status'], pages: d.pages })),
      stale: this.staleReasons(run, currentCriteriaVersion, docs),
      error: run.errorCode ? { code: run.errorCode, message: ERROR_MESSAGES[run.errorCode] ?? 'Analyse impossible.', supportId } : null,
      reviewedAt: run.reviewedAt?.toISOString() ?? null,
      reviewedBy: run.reviewedBy ? (userNames.get(run.reviewedBy) ?? null) : null,
      pendingReviews: assessments.filter((a) => a.evidenceStatus !== 'not_applicable' && !a.review).length,
    };
  }

  // ─── Revue humaine (US-AI-03.1) ────────────────────────────────────────────

  private async reviewableRun(tx: Tx, auth: AuthContext, runId: string) {
    const [run] = await tx.select().from(aiAnalysisRuns).where(eq(aiAnalysisRuns.id, runId)).for('update');
    if (!run) throw Errors.notFound();
    const { application, job } = await this.access.getApplication(tx, auth, run.applicationId);
    if (!['ready_for_review', 'reviewed'].includes(run.status)) {
      throw new AppError(409, 'AI_NOT_REVIEWABLE', 'Cette analyse n’a pas produit de résultat à revoir.');
    }
    const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
    const docs = await this.documentsOf(tx, application.candidateId);
    const stale = this.staleReasons(run, template.version, docs.map((d) => ({ id: d.id, checksum: d.checksum })));
    if (stale.length > 0) {
      throw new AppError(409, 'AI_ANALYSIS_STALE', 'Cette analyse est périmée (critères, documents ou modèle modifiés) : relancez-la avant la revue.');
    }
    return { run, template, docs };
  }

  async review(auth: AuthContext, runId: string, input: AiReviewInput, requestId: string | null): Promise<AiAnalysisDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { run } = await this.reviewableRun(tx, auth, runId);
      const output = run.output as ScreeningOutput;
      if (!output.assessments.some((a) => a.criterionKey === input.criterionKey)) throw Errors.notFound();
      await tx.insert(aiReviews).values({
        id: newId(),
        tenantId: auth.tenantId,
        runId,
        criterionKey: input.criterionKey,
        decision: input.decision,
        correction: input.decision === 'corrected' ? (input.correction ?? null) : null,
        correctedStatus: input.decision === 'corrected' ? (input.correctedStatus ?? null) : null,
        comment: input.comment ?? null,
        reviewerId: auth.userId,
      });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.review.recorded',
        resourceType: 'ai_analysis',
        resourceId: runId,
        metadata: { applicationId: run.applicationId, criterionKey: input.criterionKey, decision: input.decision, criteriaVersion: run.criteriaVersion },
        requestId,
      });
    });
    return this.getRun(auth, runId);
  }

  /** Fin de revue : chaque observation a reçu une action humaine et le dossier original a été consulté. */
  async completeReview(auth: AuthContext, runId: string, requestId: string | null): Promise<AiAnalysisDto> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const { run } = await this.reviewableRun(tx, auth, runId);
      const output = run.output as ScreeningOutput;
      const reviewed = new Set((await tx.select({ k: aiReviews.criterionKey }).from(aiReviews).where(eq(aiReviews.runId, runId))).map((r) => r.k));
      const missing = output.assessments.filter((a) => a.evidenceStatus !== 'not_applicable' && !reviewed.has(a.criterionKey));
      if (missing.length > 0) {
        throw new AppError(422, 'AI_REVIEW_INCOMPLETE', `Confirmez, corrigez ou ignorez chaque observation avant de terminer la revue (${missing.length} restante·s).`);
      }
      const now = new Date();
      await tx.update(aiAnalysisRuns).set({ status: 'reviewed', reviewedBy: auth.userId, reviewedAt: now }).where(eq(aiAnalysisRuns.id, runId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'ai.review.completed',
        resourceType: 'ai_analysis',
        resourceId: runId,
        metadata: { applicationId: run.applicationId, originalConsulted: true },
        requestId,
      });
    });
    return this.getRun(auth, runId);
  }

  // ─── Pipeline (US-AI-03.2) ─────────────────────────────────────────────────

  /**
   * Repères par candidature pour le Kanban : dernière analyse de chaque
   * candidature active. L'ordre des cartes ne change pas, rien n'est masqué.
   */
  async pipelineSummary(auth: AuthContext, jobId: string): Promise<AiPipelineSummaryDto & { applications: Record<string, { category: AiCategory | null; status: string; stale: boolean }> }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId);
      const template = await currentScorecardTemplate(tx, auth.tenantId, job.id);
      const runs = await tx.execute<{ id: string }>(sql`
        SELECT DISTINCT ON (r.application_id) r.id
        FROM ai_analysis_runs r JOIN applications a ON a.id = r.application_id
        WHERE r.job_id = ${jobId} AND a.archived_at IS NULL AND a.status = 'active'
        ORDER BY r.application_id, r.created_at DESC`);
      const ids = runs.rows.map((r) => r.id);
      const rows = ids.length ? await tx.select().from(aiAnalysisRuns).where(inArray(aiAnalysisRuns.id, ids)) : [];
      const appIds = rows.map((r) => r.applicationId);
      const docsByApp = new Map<string, { id: string; checksum: string }[]>();
      if (appIds.length) {
        const docRows = await tx
          .select({ appId: applications.id, id: candidateDocuments.id, checksum: candidateDocuments.checksum })
          .from(applications)
          .innerJoin(candidateDocuments, and(eq(candidateDocuments.candidateId, applications.candidateId), eq(candidateDocuments.scanStatus, 'clean')))
          .where(and(inArray(applications.id, appIds), isNull(applications.archivedAt)));
        for (const d of docRows) docsByApp.set(d.appId, [...(docsByApp.get(d.appId) ?? []), { id: d.id, checksum: d.checksum }]);
      }
      const byCategory = Object.fromEntries(AI_CATEGORIES.map((c) => [c, 0])) as Record<AiCategory, number>;
      const map: Record<string, { category: AiCategory | null; status: string; stale: boolean }> = {};
      let pendingReview = 0;
      for (const r of rows) {
        const stale = this.staleReasons(r, template.version, docsByApp.get(r.applicationId) ?? []).length > 0;
        map[r.applicationId] = { category: r.category, status: r.status, stale };
        if (r.category && !stale) byCategory[r.category]++;
        if (r.status === 'ready_for_review' && !stale) pendingReview++;
      }
      return { pendingReview, byCategory, analyzed: rows.length, applications: map };
    });
  }
}
