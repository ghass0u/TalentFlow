'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  AI_CATEGORY_DEFINITIONS,
  AI_CATEGORY_LABELS,
  AI_REVIEW_DECISION_LABELS,
  AI_RUN_STATUS_LABELS,
  CRITERION_STAGE_LABELS,
  EVIDENCE_STATUS_LABELS,
  EVIDENCE_STATUSES,
  STALE_REASON_LABELS,
  type AiAnalysisDto,
  type AiApplicationCopilotDto,
  type AiAssessmentDto,
  type AiCategory,
  type AiReviewDecision,
  type EvidenceStatus,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextAreaField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { aiKeys } from '@/lib/copilot';
import { formatDateTime } from '@/lib/format';

/** Couleurs neutres uniquement : une catégorie décrit l'état du dossier, jamais la valeur de la personne. */
const CATEGORY_TONE: Record<AiCategory, 'info' | 'neutral' | 'warning'> = {
  documented: 'info',
  to_clarify: 'neutral',
  incomplete: 'neutral',
  human_check: 'warning',
};
const STATUS_TONE: Record<EvidenceStatus, 'info' | 'neutral' | 'warning'> = {
  documented: 'info',
  not_found: 'neutral',
  ambiguous: 'neutral',
  contradictory: 'warning',
  not_applicable: 'neutral',
};

export function CategoryBadge({ category }: { category: AiCategory }) {
  return <Badge tone={CATEGORY_TONE[category]}>{AI_CATEGORY_LABELS[category]}</Badge>;
}

export function EvidenceStatusBadge({ status }: { status: EvidenceStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{EVIDENCE_STATUS_LABELS[status]}</Badge>;
}

function ReviewDialog({
  assessment,
  decision,
  runId,
  applicationId,
  onClose,
}: {
  assessment: AiAssessmentDto;
  decision: Exclude<AiReviewDecision, 'confirmed'>;
  runId: string;
  applicationId: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<EvidenceStatus>(assessment.evidenceStatus);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const save = useMutation({
    mutationFn: () =>
      api('POST', `/v1/ai-analyses/${runId}/reviews`, {
        criterionKey: assessment.criterionKey,
        decision,
        ...(decision === 'corrected' ? { correction: text, correctedStatus: status } : { comment: text || undefined }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: aiKeys.application(applicationId) });
      onClose();
    },
    onError: (e) => setErrors(e instanceof ApiError && Object.keys(e.fields).length ? e.fields : { _: [e instanceof Error ? e.message : 'Erreur inattendue'] }),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={decision === 'corrected' ? `Corriger : ${assessment.label}` : `Ignorer : ${assessment.label}`}
      description={
        decision === 'corrected'
          ? 'Votre correction est enregistrée à côté de l’observation d’origine, qui n’est pas modifiée.'
          : 'L’observation reste dans l’historique, marquée comme ignorée. Le motif est facultatif.'
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {decision === 'corrected' && (
          <SelectField
            label="État après vérification"
            name="correctedStatus"
            value={status}
            onChange={(e) => setStatus(e.target.value as EvidenceStatus)}
            options={EVIDENCE_STATUSES.map((s) => ({ value: s, label: EVIDENCE_STATUS_LABELS[s] }))}
          />
        )}
        <TextAreaField
          label={decision === 'corrected' ? 'Observation corrigée' : 'Motif (facultatif)'}
          name={decision === 'corrected' ? 'correction' : 'comment'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          errors={errors[decision === 'corrected' ? 'correction' : 'comment']}
          hint="Décrivez des faits liés au poste, sans jugement sur la personne."
          autoFocus
        />
        {errors._?.length ? <Alert>{errors._[0]}</Alert> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={save.isPending}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AssessmentRow({
  a,
  run,
  candidateId,
  canReview,
  applicationId,
}: {
  a: AiAssessmentDto;
  run: AiAnalysisDto;
  candidateId: string;
  canReview: boolean;
  applicationId: string;
}) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'corrected' | 'ignored' | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const confirm = useMutation({
    mutationFn: () => api('POST', `/v1/ai-analyses/${run.id}/reviews`, { criterionKey: a.criterionKey, decision: 'confirmed' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: aiKeys.application(applicationId) }),
  });
  const reviewable = canReview && run.stale.length === 0 && a.evidenceStatus !== 'not_applicable';
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="font-semibold text-neutral-950">{a.label}</h4>
          <p className="text-xs text-neutral-600">
            {a.required ? 'Obligatoire' : 'Souhaitable'} · {CRITERION_STAGE_LABELS[a.stage]}
          </p>
        </div>
        <EvidenceStatusBadge status={a.evidenceStatus} />
      </div>
      <p className="text-sm text-neutral-800">{a.observation}</p>
      {a.evidence.map((e, i) => (
        <figure key={i} className="rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2">
          <blockquote className="text-sm text-neutral-900">« {e.quote} »</blockquote>
          <figcaption className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-neutral-700">
            <span>
              {e.documentName ?? 'Document'}, page {e.page}
            </span>
            {!e.verified && <Badge tone="warning">Citation non vérifiable</Badge>}
            <a className="font-medium text-brand-700 hover:underline" href={`/api/v1/candidates/${candidateId}/documents/${e.documentId}/download`} target="_blank" rel="noreferrer">
              Voir dans le CV
            </a>
          </figcaption>
        </figure>
      ))}
      {a.limitations.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-neutral-700">
          {a.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {a.review && (
        <div className="rounded-md bg-neutral-100 px-3 py-2 text-sm text-neutral-800">
          <p>
            <span className="font-medium">{AI_REVIEW_DECISION_LABELS[a.review.decision]}</span> par {a.review.reviewer ?? '—'}, {formatDateTime(a.review.at)}
          </p>
          {a.review.correction && (
            <p className="mt-1">
              Correction{a.review.correctedStatus ? ` (${EVIDENCE_STATUS_LABELS[a.review.correctedStatus]})` : ''} : {a.review.correction}
            </p>
          )}
          {a.review.comment && <p className="mt-1">Motif : {a.review.comment}</p>}
          {a.history.length > 1 && (
            <button type="button" className="mt-1 text-xs font-medium text-brand-700 hover:underline" onClick={() => setShowHistory((v) => !v)} aria-expanded={showHistory}>
              {showHistory ? 'Masquer l’historique' : `Historique (${a.history.length})`}
            </button>
          )}
          {showHistory && (
            <ul className="mt-1 text-xs text-neutral-700">
              {a.history.slice(1).map((h) => (
                <li key={h.at}>
                  {AI_REVIEW_DECISION_LABELS[h.decision]} par {h.reviewer ?? '—'}, {formatDateTime(h.at)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {reviewable && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={`Revue : ${a.label}`}>
          <Button size="sm" variant="secondary" onClick={() => confirm.mutate()} loading={confirm.isPending}>
            Confirmer
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setDialog('corrected')}>
            Corriger
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDialog('ignored')}>
            Ignorer
          </Button>
        </div>
      )}
      {dialog && <ReviewDialog assessment={a} decision={dialog} runId={run.id} applicationId={applicationId} onClose={() => setDialog(null)} />}
    </li>
  );
}

function CompleteReview({ run, applicationId }: { run: AiAnalysisDto; applicationId: string }) {
  const qc = useQueryClient();
  const [consulted, setConsulted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useMutation({
    mutationFn: () => api('POST', `/v1/ai-analyses/${run.id}/complete`, { originalConsulted: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: aiKeys.application(applicationId) }),
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur inattendue'),
  });
  return (
    <div className="flex flex-col gap-3 border-t border-neutral-200 pt-4">
      <label className="flex items-start gap-2 text-sm text-neutral-900">
        <input type="checkbox" className="mt-0.5 size-4" checked={consulted} onChange={(e) => setConsulted(e.target.checked)} />
        J’ai consulté le dossier original et vérifié les éléments cités.
      </label>
      {error && <Alert>{error}</Alert>}
      <div>
        <Button onClick={() => done.mutate()} disabled={!consulted || run.pendingReviews > 0} loading={done.isPending}>
          Terminer la revue
        </Button>
        {run.pendingReviews > 0 && <p className="mt-1 text-xs text-neutral-700">{run.pendingReviews} observation(s) à confirmer, corriger ou ignorer.</p>}
      </div>
    </div>
  );
}

/** Module A : lecture assistée du dossier, toujours soumise à la revue humaine. */
export function AnalysisPanel({ data, candidateId, applicationId }: { data: AiApplicationCopilotDto; candidateId: string; applicationId: string }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => api('POST', `/v1/applications/${applicationId}/ai/screening-runs`),
    onSuccess: () => {
      setError(null);
      qc.invalidateQueries({ queryKey: aiKeys.application(applicationId) });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur inattendue'),
  });
  const current = data.current;
  const busy = current && ['queued', 'processing'].includes(current.status);
  const canRun = data.permissions.run && data.blockers.length === 0 && !busy;
  const runButton = data.permissions.run && (
    <Button variant={current ? 'secondary' : 'primary'} onClick={() => run.mutate()} disabled={!canRun} loading={run.isPending}>
      {current ? 'Relancer l’analyse' : 'Lancer l’analyse'}
    </Button>
  );

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-heading-sm font-semibold">Lecture assistée du dossier</h2>
          {current && (
            <p className="mt-1 text-xs text-neutral-700">
              {AI_RUN_STATUS_LABELS[current.status]} · {formatDateTime(current.createdAt)}
              {current.requestedBy ? ` par ${current.requestedBy}` : ''} · grille v{current.criteriaVersion} · {current.modelVersion} ({current.promptVersion})
            </p>
          )}
        </div>
        {runButton}
      </div>

      <div className="mt-4 flex flex-col gap-4">
        {data.blockers.map((b) => (
          <Alert key={b} tone="warning">
            {b}
          </Alert>
        ))}
        {data.warnings.map((w) => (
          <Alert key={w} tone="info">
            {w}
          </Alert>
        ))}
        {error && <Alert>{error}</Alert>}

        {!current && (
          <EmptyState
            title="Aucune analyse"
            description="L’analyse relève dans les documents les éléments liés aux critères de la grille de l’offre, avec leur source. Elle ne note pas, ne classe pas et ne déplace aucune candidature."
          />
        )}

        {busy && (
          <div aria-live="polite" className="flex flex-col gap-2">
            <p className="text-sm text-neutral-800">Analyse en cours : le dossier reste consultable.</p>
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}

        {current?.error && (
          <Alert tone={current.status === 'blocked_by_policy' ? 'warning' : 'danger'} title={current.status === 'blocked_by_policy' ? 'Sortie bloquée par la politique' : 'Analyse impossible'}>
            {current.error.message} Identifiant pour le support : {current.error.supportId}.
          </Alert>
        )}

        {current && current.stale.length > 0 && (
          <Alert tone="warning" title="Analyse périmée : elle n’est plus présentée comme actuelle">
            <ul className="list-disc pl-5">
              {current.stale.map((s) => (
                <li key={s}>{STALE_REASON_LABELS[s]}</li>
              ))}
            </ul>
            Relancez l’analyse pour revoir le dossier à jour.
          </Alert>
        )}

        {current?.category && (
          <div className={current.stale.length ? 'opacity-70' : undefined}>
            <div className="rounded-md border border-neutral-200 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-neutral-700">Repère de traitement :</span>
                <CategoryBadge category={current.category} />
              </div>
              <p className="mt-1 text-sm text-neutral-800">{AI_CATEGORY_DEFINITIONS[current.category].definition}</p>
              <p className="text-sm text-neutral-700">{AI_CATEGORY_DEFINITIONS[current.category].action}</p>
              <p className="mt-2 text-xs text-neutral-600">Ce repère décrit l’état des informations du dossier. Ce n’est ni une note ni un avis sur la personne.</p>
            </div>

            {current.summary.length > 0 && (
              <section className="mt-4">
                <h3 className="mb-2 text-sm font-semibold text-neutral-950">Synthèse factuelle</h3>
                <ul className="list-disc pl-5 text-sm text-neutral-800">
                  {current.summary.map((s, i) => (
                    <li key={i}>
                      {s.text}
                      {s.evidence[0] && <span className="text-neutral-600"> (source : page {s.evidence[0].page})</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="mt-4">
              <h3 className="mb-2 text-sm font-semibold text-neutral-950">Critères du poste</h3>
              <ul className="divide-y divide-neutral-200">
                {current.assessments.map((a) => (
                  <AssessmentRow key={a.criterionKey} a={a} run={current} candidateId={candidateId} canReview={data.permissions.review} applicationId={applicationId} />
                ))}
              </ul>
            </section>

            {(current.limitations.length > 0 || current.documents.length > 0) && (
              <section className="mt-4">
                <h3 className="mb-2 text-sm font-semibold text-neutral-950">Limites de l’analyse</h3>
                <ul className="list-disc pl-5 text-sm text-neutral-800">
                  {current.documents.map((d) => (
                    <li key={d.documentId}>
                      {d.name} : {d.status === 'ok' ? `${d.pages} page(s) analysée(s)` : 'non analysé'}
                    </li>
                  ))}
                  {current.limitations.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                  <li>Un élément « non trouvé » signifie seulement qu’il n’apparaît pas dans les documents analysés.</li>
                </ul>
              </section>
            )}

            {current.status === 'reviewed' ? (
              <p className="mt-4 border-t border-neutral-200 pt-4 text-sm text-neutral-800">
                Revue terminée par {current.reviewedBy ?? '—'} le {current.reviewedAt ? formatDateTime(current.reviewedAt) : '—'}.
              </p>
            ) : (
              data.permissions.review && current.status === 'ready_for_review' && current.stale.length === 0 && (
                <div className="mt-4">
                  <CompleteReview run={current} applicationId={applicationId} />
                </div>
              )
            )}
          </div>
        )}

        {data.history.length > 1 && (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium text-neutral-900">Analyses précédentes ({data.history.length - 1})</summary>
            <ul className="mt-2 flex flex-col gap-1 text-neutral-700">
              {data.history.slice(1).map((h) => (
                <li key={h.id}>
                  {formatDateTime(h.createdAt)} · {AI_RUN_STATUS_LABELS[h.status]}
                  {h.category ? ` · ${AI_CATEGORY_LABELS[h.category]}` : ''} · grille v{h.criteriaVersion}
                  {h.stale ? ' · périmée' : ''}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}
