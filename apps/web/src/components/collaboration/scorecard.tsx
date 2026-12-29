'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  RECOMMENDATION_LABELS,
  RECOMMENDATIONS,
  SCORE_LEVEL_LABELS,
  SCORE_LEVELS,
  type InterviewDto,
  type Recommendation,
  type ScoreLevel,
  type ScorecardAnswerDto,
  type ScorecardCriterion,
  type ScorecardDto,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge } from '@/components/ui/feedback';
import { api, ApiError } from '@/lib/api';
import { collabKeys } from '@/lib/collaboration';
import { formatDateTime } from '@/lib/format';

const LEVEL_TONES: Record<ScoreLevel, 'neutral' | 'info' | 'success'> = { to_explore: 'neutral', meets: 'info', exceeds: 'success' };

/** Lecture d'une scorecard soumise : niveaux en texte, notes factuelles. */
export function ScorecardView({ scorecard, title }: { scorecard: ScorecardDto; title?: string }) {
  return (
    <article className="rounded-md border border-neutral-200 p-4">
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-semibold text-neutral-950">{title ?? scorecard.interviewer.name}</h4>
        <p className="text-xs text-neutral-600">
          {scorecard.status === 'submitted' && scorecard.submittedAt ? `Soumise le ${formatDateTime(scorecard.submittedAt)}` : 'Brouillon'}
        </p>
      </header>
      <dl className="flex flex-col gap-3">
        {scorecard.criteria.map((c) => {
          const a = scorecard.answers[c.key];
          return (
            <div key={c.key}>
              <dt className="flex flex-wrap items-center gap-2 text-sm font-medium text-neutral-900">
                {c.label}
                {a?.level ? <Badge tone={LEVEL_TONES[a.level]}>{SCORE_LEVEL_LABELS[a.level]}</Badge> : <span className="text-xs font-normal text-neutral-600">Non évalué</span>}
              </dt>
              {a?.note && <dd className="mt-1 whitespace-pre-line text-sm text-neutral-700">{a.note}</dd>}
            </div>
          );
        })}
      </dl>
      {(scorecard.comment || scorecard.recommendation) && (
        <div className="mt-3 border-t border-neutral-100 pt-3 text-sm">
          {scorecard.recommendation && (
            <p>
              <span className="text-neutral-600">Avis : </span>
              <span className="font-medium">{RECOMMENDATION_LABELS[scorecard.recommendation]}</span>
            </p>
          )}
          {scorecard.comment && <p className="mt-1 whitespace-pre-line text-neutral-800">{scorecard.comment}</p>}
        </div>
      )}
    </article>
  );
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Saisie de la scorecard (PRD §3.3 F) : brouillon autosauvegardé, soumission
 * confirmée, critères obligatoires signalés sans perdre la saisie.
 */
export function ScorecardForm({ interview }: { interview: InterviewDto }) {
  const queryClient = useQueryClient();
  const initial = interview.myScorecardDetail;
  const criteria: ScorecardCriterion[] = interview.criteria;
  const [answers, setAnswers] = useState<Record<string, ScorecardAnswerDto>>(initial?.answers ?? {});
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [recommendation, setRecommendation] = useState<Recommendation | null>(initial?.recommendation ?? null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [savedAt, setSavedAt] = useState<string | null>(initial?.updatedAt ?? null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const dirty = useRef(false);
  const started = new Date(interview.startAt).getTime() <= Date.now();
  const body = { answers, comment: comment || null, recommendation };

  // Autosauvegarde 1,5 s après la dernière modification.
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(async () => {
      setSaveState('saving');
      try {
        const saved = await api<ScorecardDto>('PUT', `/v1/interviews/${interview.id}/scorecard`, body);
        setSavedAt(saved.updatedAt);
        setSaveState('saved');
        dirty.current = false;
      } catch {
        setSaveState('error');
      }
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers, comment, recommendation]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const change = (fn: () => void) => {
    dirty.current = true;
    fn();
  };
  const setAnswer = (key: string, patch: Partial<ScorecardAnswerDto>) =>
    change(() => {
      setAnswers((a) => ({ ...a, [key]: { ...a[key], ...patch } }));
      setErrors((e) => {
        const { [`answers.${key}`]: _removed, ...rest } = e;
        return rest;
      });
    });

  const submit = useMutation({
    mutationFn: () => api<InterviewDto>('POST', `/v1/interviews/${interview.id}/scorecard/submit`, body),
    onSuccess: (updated) => {
      dirty.current = false;
      setConfirming(false);
      queryClient.setQueryData(collabKeys.interview(interview.id), updated);
      void queryClient.invalidateQueries({ queryKey: collabKeys.interviews });
      void queryClient.invalidateQueries({ queryKey: collabKeys.application(interview.applicationId) });
    },
    onError: (err) => {
      setConfirming(false);
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setFormError(err.message);
        const first = Object.keys(err.fields)[0];
        if (first) document.querySelector<HTMLElement>(`[data-criterion="${first.replace('answers.', '')}"] input`)?.focus();
      } else setFormError('Soumission impossible.');
    },
  });

  const missingRequired = criteria.filter((c) => c.required && !answers[c.key]?.level);

  return (
    <div className="flex flex-col gap-5">
      {formError && <Alert>{formError}</Alert>}
      <p className="text-sm text-neutral-700">
        Évaluez des faits observés pendant l’entretien, en lien avec le poste. Les critères marqués d’un astérisque sont obligatoires.
      </p>

      {criteria.map((c) => {
        const a = answers[c.key];
        const fieldError = errors[`answers.${c.key}`];
        const groupId = `crit-${c.key}`;
        return (
          <fieldset key={c.key} data-criterion={c.key} aria-describedby={`${groupId}-def${fieldError ? ` ${groupId}-err` : ''}`} className="rounded-md border border-neutral-200 p-4">
            <legend className="px-1 text-sm font-semibold text-neutral-950">
              {c.label}
              {c.required && <span aria-hidden className="text-danger-700"> *</span>}
              {c.required && <span className="sr-only"> (obligatoire)</span>}
            </legend>
            <p id={`${groupId}-def`} className="mb-3 text-sm text-neutral-700">
              {c.definition}
            </p>
            <div role="radiogroup" aria-label={`Niveau pour ${c.label}`} className="flex flex-wrap gap-2">
              {SCORE_LEVELS.map((level) => (
                <label
                  key={level}
                  className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${a?.level === level ? 'border-brand-600 bg-brand-50 font-medium text-brand-900' : 'border-neutral-300 hover:bg-neutral-50'}`}
                >
                  <input type="radio" name={`level-${c.key}`} className="size-4 accent-brand-700" checked={a?.level === level} onChange={() => setAnswer(c.key, { level })} />
                  {SCORE_LEVEL_LABELS[level]}
                </label>
              ))}
            </div>
            {fieldError && (
              <p id={`${groupId}-err`} className="mt-2 text-sm text-danger-700">
                {fieldError[0]}
              </p>
            )}
            <label htmlFor={`${groupId}-note`} className="mt-3 block text-sm font-medium text-neutral-900">
              Observations <span className="font-normal text-neutral-600">(facultatif)</span>
            </label>
            <textarea
              id={`${groupId}-note`}
              rows={2}
              maxLength={1000}
              value={a?.note ?? ''}
              onChange={(e) => setAnswer(c.key, { note: e.target.value })}
              className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm focus:border-brand-600 focus:outline-none"
            />
          </fieldset>
        );
      })}

      <fieldset className="rounded-md border border-neutral-200 p-4">
        <legend className="px-1 text-sm font-semibold text-neutral-950">
          Avis global <span className="font-normal text-neutral-600">(facultatif)</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {RECOMMENDATIONS.map((r) => (
            <label
              key={r}
              className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${recommendation === r ? 'border-brand-600 bg-brand-50 font-medium text-brand-900' : 'border-neutral-300 hover:bg-neutral-50'}`}
            >
              <input type="radio" name="recommendation" className="size-4 accent-brand-700" checked={recommendation === r} onChange={() => change(() => setRecommendation(r))} />
              {RECOMMENDATION_LABELS[r]}
            </label>
          ))}
          {recommendation && (
            <Button type="button" variant="ghost" size="sm" onClick={() => change(() => setRecommendation(null))}>
              Effacer
            </Button>
          )}
        </div>
        <label htmlFor="scorecard-comment" className="mt-3 block text-sm font-medium text-neutral-900">
          Commentaire
        </label>
        <textarea
          id="scorecard-comment"
          rows={3}
          maxLength={3000}
          value={comment}
          onChange={(e) => change(() => setComment(e.target.value))}
          aria-describedby="scorecard-comment-hint"
          className="mt-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm focus:border-brand-600 focus:outline-none"
        />
        <p id="scorecard-comment-hint" className="mt-1 text-xs text-neutral-600">
          Restez factuel : pas de remarque sur l’âge, la santé, la situation familiale, l’origine ou tout autre attribut personnel.
        </p>
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-neutral-600" aria-live="polite">
          {saveState === 'saving'
            ? 'Enregistrement…'
            : saveState === 'error'
              ? 'Brouillon non enregistré — vérifiez votre connexion.'
              : savedAt
                ? `Brouillon enregistré à ${new Date(savedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
                : 'Le brouillon s’enregistre automatiquement.'}
        </p>
        <Button onClick={() => setConfirming(true)} disabled={!started} title={started ? undefined : 'Disponible une fois l’entretien commencé'}>
          Soumettre l’évaluation
        </Button>
      </div>
      {!started && <p className="text-sm text-neutral-600">La soumission sera possible une fois l’entretien commencé. Vous pouvez préparer vos notes dès maintenant.</p>}

      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Soumettre l’évaluation ?"
        description="Une fois soumise, l’évaluation est verrouillée. Seule l’équipe recrutement peut la rouvrir."
      >
        {missingRequired.length > 0 && (
          <Alert tone="warning">Critères obligatoires non évalués : {missingRequired.map((c) => c.label).join(', ')}.</Alert>
        )}
        <div className="mt-4 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            Continuer la saisie
          </Button>
          <Button loading={submit.isPending} onClick={() => submit.mutate()}>
            Soumettre
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
