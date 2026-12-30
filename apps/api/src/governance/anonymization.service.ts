import { Injectable, OnModuleInit } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/errors';
import type { Tx } from '../db/db.service';
import {
  aiAnalysisRuns,
  aiReviews,
  applications,
  documentTexts,
  interviewGuides,
  interviewGuideVersions,
  rejectionDrafts,
  candidateDocuments,
  candidates,
  candidateTags,
  comments,
  communications,
  interviews,
  offerEvents,
  offers,
  offerVersions,
} from '../db/schema';
import { FileStorage } from '../files/storage.service';
import { OutboxProcessor } from '../outbox/outbox.processor';
import { OutboxService } from '../outbox/outbox.service';

export const ANONYMIZED_FIRST_NAME = 'Candidat';
export const ANONYMIZED_LAST_NAME = 'anonymisé';
const ERASED = '[contenu effacé]';

/**
 * Anonymisation d'un candidat (effacement RGPD, fin de conservation).
 *
 * Supprimé ou vidé : identité et coordonnées, documents (fichiers compris, via
 * l'outbox), étiquettes, textes libres (commentaires, observations et
 * commentaires d'évaluation, emails, consignes et motifs). Conservé : la
 * structure anonyme (candidatures, étapes, dates, niveaux d'évaluation), qui ne
 * permet plus d'identifier la personne et alimente les statistiques agrégées.
 * L'audit garde la trace de l'opération sans donnée personnelle.
 */
@Injectable()
export class AnonymizationService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly processor: OutboxProcessor,
    private readonly storage: FileStorage,
  ) {}

  onModuleInit() {
    // Suppression des fichiers après validation de la transaction d'effacement.
    this.processor.register('storage.delete', async (_tx, _tenantId, message) => {
      if (message.type !== 'storage.delete') return;
      for (const key of message.payload.keys) await this.storage.remove(key);
    });
  }

  async anonymize(tx: Tx, input: { tenantId: string; candidateId: string; actorId: string | null; reason: string; requestId?: string | null }): Promise<void> {
    const [candidate] = await tx.select().from(candidates).where(eq(candidates.id, input.candidateId)).for('update');
    if (!candidate) throw new AppError(404, 'NOT_FOUND', 'Ressource introuvable.');
    if (candidate.anonymizedAt) return;
    if (candidate.legalHoldReason) {
      throw new AppError(409, 'LEGAL_HOLD', 'Ce dossier fait l’objet d’un gel légal : levez-le avant toute suppression.');
    }

    // Autorise la mise à jour des textes libres des journaux append-only pour cette transaction uniquement.
    await tx.execute(sql`SELECT set_config('talentflow.erasure', 'on', true)`);

    const appRows = await tx.select({ id: applications.id }).from(applications).where(eq(applications.candidateId, candidate.id));
    const appIds = appRows.map((a) => a.id);
    const now = new Date();

    await tx
      .update(candidates)
      .set({
        firstName: ANONYMIZED_FIRST_NAME,
        lastName: ANONYMIZED_LAST_NAME,
        email: null,
        phone: null,
        headline: null,
        city: null,
        country: null,
        linkedinUrl: null,
        poolUntil: null,
        anonymizedAt: now,
        archivedAt: candidate.archivedAt ?? now,
        updatedAt: now,
        version: candidate.version + 1,
      })
      .where(eq(candidates.id, candidate.id));

    // Données dérivées par le Copilot : jamais conservées plus longtemps que leurs sources (spec §10.3).
    if (appIds.length) {
      const guideIds = (await tx.select({ id: interviewGuides.id }).from(interviewGuides).where(inArray(interviewGuides.applicationId, appIds))).map((g) => g.id);
      if (guideIds.length) await tx.delete(interviewGuideVersions).where(inArray(interviewGuideVersions.guideId, guideIds));
      await tx.delete(interviewGuides).where(inArray(interviewGuides.applicationId, appIds));
      await tx.delete(rejectionDrafts).where(inArray(rejectionDrafts.applicationId, appIds));
      const runIds = (await tx.select({ id: aiAnalysisRuns.id }).from(aiAnalysisRuns).where(inArray(aiAnalysisRuns.applicationId, appIds))).map((r) => r.id);
      if (runIds.length) await tx.delete(aiReviews).where(inArray(aiReviews.runId, runIds));
      await tx.delete(aiAnalysisRuns).where(inArray(aiAnalysisRuns.applicationId, appIds));
    }
    // Propositions d'embauche : conditions et documents nominatifs supprimés avec le dossier.
    const offerRows = await tx.select({ id: offers.id }).from(offers).where(eq(offers.candidateId, candidate.id));
    const offerKeys: string[] = [];
    if (offerRows.length) {
      const ids = offerRows.map((o) => o.id);
      const versions = await tx.delete(offerVersions).where(inArray(offerVersions.offerId, ids)).returning({ key: offerVersions.documentKey });
      offerKeys.push(...versions.map((v) => v.key).filter((k): k is string => Boolean(k)));
      await tx.delete(offerEvents).where(inArray(offerEvents.offerId, ids));
      await tx.delete(offers).where(inArray(offers.id, ids));
    }
    const docIds = (await tx.select({ id: candidateDocuments.id }).from(candidateDocuments).where(eq(candidateDocuments.candidateId, candidate.id))).map((d) => d.id);
    if (docIds.length) await tx.delete(documentTexts).where(inArray(documentTexts.documentId, docIds));

    const docs = await tx.delete(candidateDocuments).where(eq(candidateDocuments.candidateId, candidate.id)).returning({ key: candidateDocuments.storageKey });
    await tx.delete(candidateTags).where(eq(candidateTags.candidateId, candidate.id));

    if (appIds.length) {
      const inApps = inArray(comments.applicationId, appIds);
      await tx.update(comments).set({ body: ERASED, deletedAt: now, updatedAt: now }).where(inApps);
      await tx
        .update(communications)
        .set({ recipient: 'efface@invalid', subject: ERASED, body: ERASED, updatedAt: now })
        .where(inArray(communications.applicationId, appIds));
      const interviewRows = await tx
        .update(interviews)
        .set({ instructions: null, cancelReason: null, updatedAt: now })
        .where(inArray(interviews.applicationId, appIds))
        .returning({ id: interviews.id });
      if (interviewRows.length) {
        const ids = interviewRows.map((i) => i.id);
        // Niveaux conservés (structure anonyme) ; observations et commentaires effacés.
        await tx.execute(sql`
          UPDATE scorecard_submissions SET comment = NULL, updated_at = now(),
            answers = coalesce((SELECT jsonb_object_agg(k, jsonb_build_object('level', v->'level', 'note', NULL))
                                FROM jsonb_each(answers) AS e(k, v)), '{}'::jsonb)
          WHERE interview_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
      }
      const list = sql.join(appIds.map((id) => sql`${id}`), sql`, `);
      await tx.execute(sql`UPDATE application_stage_history SET comment = NULL WHERE application_id IN (${list}) AND comment IS NOT NULL`);
      await tx.execute(sql`UPDATE interview_events SET reason = NULL WHERE application_id IN (${list}) AND reason IS NOT NULL`);
      await tx.execute(sql`UPDATE scorecard_events SET reason = NULL WHERE application_id IN (${list}) AND reason IS NOT NULL`);
    }

    if (docs.length || offerKeys.length) {
      await this.outbox.enqueue(tx, input.tenantId, { type: 'storage.delete', payload: { keys: [...docs.map((d) => d.key), ...offerKeys] } });
    }
    await this.audit.record(tx, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      action: 'candidate.anonymized',
      resourceType: 'candidate',
      resourceId: candidate.id,
      metadata: { reason: input.reason, applications: appIds.length, documents: docs.length, aiData: 'deleted' },
      requestId: input.requestId ?? null,
    });
  }
}
