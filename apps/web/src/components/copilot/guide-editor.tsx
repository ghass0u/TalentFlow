'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  GUIDE_LANGUAGE_LABELS,
  GUIDE_LANGUAGES,
  NOT_EVALUATED_LABEL,
  QUESTION_TYPE_LABELS,
  QUESTION_TYPES,
  SCORE_LEVEL_ANCHORS,
  SCORE_LEVEL_LABELS,
  SCORE_LEVELS,
  type GuideLanguage,
  type GuideQuestion,
  type InterviewGuideDto,
  type QuestionType,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { aiKeys, useGuides } from '@/lib/copilot';
import { formatDateTime } from '@/lib/format';
import { useUnsavedChangesWarning } from '@/lib/hooks';

type InterviewOption = { id: string; label: string };

function errorText(e: unknown) {
  if (e instanceof ApiError) return Object.values(e.fields)[0]?.[0] ?? e.message;
  return e instanceof Error ? e.message : 'Erreur inattendue';
}

function GenerateDialog({ applicationId, interviews, onClose }: { applicationId: string; interviews: InterviewOption[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [duration, setDuration] = useState('45');
  const [language, setLanguage] = useState<GuideLanguage>('fr');
  const [interviewId, setInterviewId] = useState(interviews[0]?.id ?? '');
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const generate = useMutation({
    mutationFn: () =>
      api<InterviewGuideDto>('POST', `/v1/applications/${applicationId}/ai/interview-guides`, {
        durationMinutes: Number(duration),
        language,
        interviewId: interviewId || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: aiKeys.guides(applicationId) });
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError && e.fields.durationMinutes ? { field: 'durationMinutes', message: e.message } : { message: errorText(e) }),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Préparer un guide d’entretien"
      description="Questions communes à toutes les personnes reçues pour ce poste, complétées par des clarifications issues des seules observations que vous avez confirmées ou corrigées."
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          generate.mutate();
        }}
      >
        <TextField
          label="Durée prévue (minutes)"
          name="durationMinutes"
          type="number"
          min={15}
          max={180}
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          errors={error?.field === 'durationMinutes' ? [error.message] : undefined}
        />
        <SelectField label="Langue de l’entretien" name="language" value={language} onChange={(e) => setLanguage(e.target.value as GuideLanguage)} options={GUIDE_LANGUAGES.map((l) => ({ value: l, label: GUIDE_LANGUAGE_LABELS[l] }))} />
        <SelectField
          label="Entretien concerné"
          name="interviewId"
          value={interviewId}
          onChange={(e) => setInterviewId(e.target.value)}
          options={[{ value: '', label: 'Aucun pour l’instant' }, ...interviews.map((i) => ({ value: i.id, label: i.label }))]}
          hint="Le guide n’est visible des participants qu’une fois partagé."
        />
        {error && !error.field && <Alert>{error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={generate.isPending}>
            Préparer le guide
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const indicatorsText = (q: GuideQuestion) => q.indicators.join('\n');

/** Guide éditable : questions, critère relié, temps indicatif, indicateurs observables, versions. */
export function GuideEditor({ guide, interviews = [], invalidate }: { guide: InterviewGuideDto; interviews?: InterviewOption[]; invalidate: () => void }) {
  const [questions, setQuestions] = useState<GuideQuestion[]>(guide.questions);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const [shareTo, setShareTo] = useState(guide.interviewId ?? interviews[0]?.id ?? '');
  useUnsavedChangesWarning(dirty);
  useEffect(() => {
    setQuestions(guide.questions);
    setDirty(false);
  }, [guide.id, guide.version, guide.questions]);

  const labels = new Map(guide.criteria.map((c) => [c.key, c.label]));
  const total = questions.reduce((n, q) => n + q.minutes, 0);
  const editable = guide.canEdit && viewVersion === null;
  const old = useQuery({
    queryKey: ['ai', 'guide', guide.id, 'version', viewVersion],
    queryFn: () => api<{ version: number; questions: GuideQuestion[]; author: string | null; at: string }>('GET', `/v1/interview-guides/${guide.id}/versions/${viewVersion}`),
    enabled: viewVersion !== null,
  });
  const shown = viewVersion !== null ? (old.data?.questions ?? []) : questions;

  const update = (i: number, patch: Partial<GuideQuestion>) => {
    setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
    setDirty(true);
  };
  const move = (i: number, d: -1 | 1) => {
    setQuestions((qs) => {
      const next = [...qs];
      const [q] = next.splice(i, 1);
      next.splice(i + d, 0, q!);
      return next;
    });
    setDirty(true);
  };
  const save = useMutation({
    mutationFn: () => api('PATCH', `/v1/interview-guides/${guide.id}`, { expectedVersion: guide.version, questions }),
    onSuccess: () => {
      setError(null);
      setDirty(false);
      invalidate();
    },
    onError: (e) => setError(errorText(e)),
  });
  const share = useMutation({
    mutationFn: () => api('POST', `/v1/interview-guides/${guide.id}/share`, { expectedVersion: guide.version, interviewId: shareTo }),
    onSuccess: invalidate,
    onError: (e) => setError(errorText(e)),
  });

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="inline text-neutral-600">Poste : </dt>
          <dd className="inline text-neutral-900">{guide.header.jobTitle}</dd>
        </div>
        <div>
          <dt className="inline text-neutral-600">Candidat·e : </dt>
          <dd className="inline text-neutral-900">{guide.header.candidateName}</dd>
        </div>
        <div>
          <dt className="inline text-neutral-600">Étape : </dt>
          <dd className="inline text-neutral-900">{guide.header.stage ?? '—'}</dd>
        </div>
        <div>
          <dt className="inline text-neutral-600">Durée et langue : </dt>
          <dd className="inline text-neutral-900">
            {guide.durationMinutes} min · {GUIDE_LANGUAGE_LABELS[guide.language]}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="inline text-neutral-600">Version : </dt>
          <dd className="inline text-neutral-900">
            v{guide.version}, modifiée par {guide.updatedBy ?? '—'} le {formatDateTime(guide.updatedAt)} · préparée par {guide.generatedBy ?? '—'} ({guide.modelVersion}, {guide.promptVersion})
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {guide.status === 'shared' ? <Badge tone="info">Partagé : {guide.interviewLabel ?? 'entretien'}</Badge> : <Badge>Brouillon, non partagé</Badge>}
        {guide.versions.length > 1 && (
          <SelectField
            label="Version affichée"
            name="version"
            className="h-8 w-auto text-sm"
            value={viewVersion === null ? '' : String(viewVersion)}
            onChange={(e) => setViewVersion(e.target.value ? Number(e.target.value) : null)}
            options={[
              { value: '', label: `Actuelle (v${guide.version})` },
              ...guide.versions.filter((v) => v.version !== guide.version).map((v) => ({ value: String(v.version), label: `v${v.version} · ${v.author ?? '—'} · ${formatDateTime(v.at)}` })),
            ]}
          />
        )}
      </div>

      <ol className="flex flex-col gap-3">
        {shown.map((q, i) => (
          <li key={`${q.id}-${i}`} className="rounded-md border border-neutral-200 p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-neutral-900">Question {i + 1}</span>
              <Badge>{q.core ? 'Commune au poste' : 'Clarification personnalisée'}</Badge>
              <span className="text-neutral-700">{q.criterionKey ? (labels.get(q.criterionKey) ?? q.criterionKey) : 'Hors grille'}</span>
              <span className="text-neutral-700">· {q.minutes} min</span>
            </div>
            {editable ? (
              <div className="flex flex-col gap-3">
                <TextAreaField label="Question" name={`question-${i}`} className="min-h-20" value={q.question} onChange={(e) => update(i, { question: e.target.value })} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <SelectField label="Type" name={`type-${i}`} value={q.type} onChange={(e) => update(i, { type: e.target.value as QuestionType })} options={QUESTION_TYPES.map((t) => ({ value: t, label: QUESTION_TYPE_LABELS[t] }))} />
                  <TextField label="Temps indicatif (min)" name={`minutes-${i}`} type="number" min={1} max={60} value={q.minutes} onChange={(e) => update(i, { minutes: Math.max(1, Number(e.target.value) || 1) })} />
                </div>
                <TextAreaField
                  label="Indicateurs observables (un par ligne)"
                  name={`indicators-${i}`}
                  className="min-h-20"
                  value={indicatorsText(q)}
                  onChange={(e) => update(i, { indicators: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 6) })}
                />
              </div>
            ) : (
              <>
                <p className="text-sm font-medium text-neutral-950">{q.question}</p>
                <p className="mt-1 text-xs text-neutral-700">{QUESTION_TYPE_LABELS[q.type]}</p>
                {q.indicators.length > 0 && (
                  <ul className="mt-2 list-disc pl-5 text-sm text-neutral-800">
                    {q.indicators.map((ind) => (
                      <li key={ind}>{ind}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {q.context && <p className="mt-2 text-xs text-neutral-700">Contexte : {q.context}{q.source ? ` (page ${q.source.page})` : ''}</p>}
            {editable && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Monter la question ${i + 1}`}>
                  Monter
                </Button>
                <Button size="sm" variant="ghost" onClick={() => move(i, 1)} disabled={i === questions.length - 1} aria-label={`Descendre la question ${i + 1}`}>
                  Descendre
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setQuestions((qs) => qs.filter((_, j) => j !== i));
                    setDirty(true);
                  }}
                  disabled={questions.length === 1}
                >
                  Supprimer
                </Button>
              </div>
            )}
          </li>
        ))}
      </ol>

      <details className="rounded-md bg-neutral-50 px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium text-neutral-900">Grille d’évaluation (échelle commune)</summary>
        <ul className="mt-2 flex flex-col gap-1 text-neutral-800">
          {SCORE_LEVELS.map((l) => (
            <li key={l}>
              <span className="font-medium">{SCORE_LEVEL_LABELS[l]}</span> : {SCORE_LEVEL_ANCHORS[l]}
            </li>
          ))}
          <li>
            <span className="font-medium">{NOT_EVALUATED_LABEL}</span> : la question n’a pas été posée ou le sujet n’a pas été couvert.
          </li>
        </ul>
        <p className="mt-2 text-xs text-neutral-700">Vos notes et niveaux se saisissent dans l’évaluation de l’entretien. Rien n’est prérempli et aucun score global n’est calculé.</p>
      </details>

      {error && <Alert>{error}</Alert>}
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setQuestions((qs) => [...qs, { id: `q${qs.length + 1}-${Date.now().toString(36)}`, criterionKey: null, type: 'past_experience', core: false, question: '', context: null, source: null, minutes: 5, indicators: [] }]);
              setDirty(true);
            }}
          >
            Ajouter une question
          </Button>
          <Button onClick={() => save.mutate()} disabled={!dirty} loading={save.isPending}>
            Enregistrer (v{guide.version + 1})
          </Button>
          <span className={`text-sm ${total > guide.durationMinutes ? 'text-warning-800' : 'text-neutral-700'}`}>
            Total : {total} min sur {guide.durationMinutes}
          </span>
        </div>
      )}
      {guide.canEdit && interviews.length > 0 && viewVersion === null && (
        <div className="flex flex-wrap items-end gap-2 border-t border-neutral-200 pt-4">
          <SelectField label="Partager avec l’entretien" name="shareTo" value={shareTo} onChange={(e) => setShareTo(e.target.value)} options={interviews.map((i) => ({ value: i.id, label: i.label }))} />
          <Button variant="secondary" onClick={() => share.mutate()} disabled={!shareTo || dirty} loading={share.isPending}>
            {guide.status === 'shared' ? 'Mettre à jour le partage' : 'Partager'}
          </Button>
          <p className="w-full text-xs text-neutral-700">Les participants voient le guide et peuvent l’adapter. Chaque modification crée une version.</p>
        </div>
      )}
    </div>
  );
}

/** Guides d'une candidature (onglet Copilot). */
export function GuidesSection({ applicationId, interviews, canManage }: { applicationId: string; interviews: InterviewOption[]; canManage: boolean }) {
  const qc = useQueryClient();
  const guides = useGuides(applicationId, canManage);
  const [generating, setGenerating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  if (!canManage) return null;
  const list = guides.data ?? [];
  const active = list.find((g) => g.id === openId) ?? list[0];
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-heading-sm font-semibold">Guide d’entretien</h2>
          <p className="mt-1 text-sm text-neutral-700">Questions ouvertes reliées aux critères du poste, à relire et adapter avant de les partager.</p>
        </div>
        <Button variant={list.length ? 'secondary' : 'primary'} onClick={() => setGenerating(true)}>
          {list.length ? 'Préparer un nouveau guide' : 'Préparer un guide'}
        </Button>
      </div>
      <div className="mt-4">
        {guides.isPending ? null : guides.error ? (
          <Alert>{errorText(guides.error)}</Alert>
        ) : !active ? (
          <EmptyState title="Aucun guide" description="Préparez un guide à partir des critères de l’offre et des points à clarifier que vous avez confirmés." />
        ) : (
          <>
            {list.length > 1 && (
              <SelectField
                label="Guide"
                name="guide"
                className="mb-4"
                value={active.id}
                onChange={(e) => setOpenId(e.target.value)}
                options={list.map((g) => ({ value: g.id, label: `${formatDateTime(g.createdAt)} · ${g.durationMinutes} min · ${GUIDE_LANGUAGE_LABELS[g.language]}${g.status === 'shared' ? ' · partagé' : ''}` }))}
              />
            )}
            <GuideEditor guide={active} interviews={interviews} invalidate={() => qc.invalidateQueries({ queryKey: aiKeys.guides(applicationId) })} />
          </>
        )}
      </div>
      {generating && <GenerateDialog applicationId={applicationId} interviews={interviews} onClose={() => setGenerating(false)} />}
    </Card>
  );
}
