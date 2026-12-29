'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { CRITERION_STAGE_LABELS, CRITERION_STAGES, normalizeCriterion, protectedTermIn, ROLE_LABELS, type CriterionStage, type JobDto, type ScorecardCriterion, type ScorecardTemplateDto, type TeamMemberDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, Skeleton } from '@/components/ui/feedback';
import { SelectField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { collabKeys, useScorecardTemplate, useTeam } from '@/lib/collaboration';
import { keys, useActiveMembers } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

function Team({ job }: { job: JobDto }) {
  const { data: me } = useMe();
  const canManage = hasPermission(me, 'jobs.team.manage');
  const team = useTeam(job.id);
  const members = useActiveMembers(me);
  const queryClient = useQueryClient();
  const [userId, setUserId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const onDone = (list: TeamMemberDto[]) => {
    queryClient.setQueryData(collabKeys.team(job.id), list);
    void queryClient.invalidateQueries({ queryKey: keys.job(job.id) });
    setError(null);
  };
  const add = useMutation({
    mutationFn: () => api<TeamMemberDto[]>('POST', `/v1/jobs/${job.id}/team`, { userId }),
    onSuccess: (list) => {
      setUserId('');
      onDone(list);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Ajout impossible.'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<TeamMemberDto[]>('DELETE', `/v1/jobs/${job.id}/team/${id}`),
    onSuccess: onDone,
  });
  const inTeam = new Set((team.data ?? []).map((m) => m.userId));
  const candidates = (members.data ?? []).filter((m) => !inTeam.has(m.userId) && m.userId !== job.hiringManager?.id);

  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Équipe de recrutement</h2>
      <p className="mb-4 mt-1 text-sm text-neutral-700">
        Un Hiring Manager membre de l’équipe accède à l’offre et à ses candidatures. Les Interviewers accèdent uniquement aux entretiens auxquels ils participent.
      </p>
      <ul className="mb-4 flex flex-col divide-y divide-neutral-100 text-sm">
        {job.hiringManager && (
          <li className="flex items-center justify-between py-2">
            <span>
              <span className="font-medium">{job.hiringManager.name}</span> <Badge tone="brand">Hiring Manager principal</Badge>
            </span>
            <span className="text-xs text-neutral-600">Modifiable dans « Modifier l’offre »</span>
          </li>
        )}
        {team.isPending && <Skeleton className="h-10 w-full" />}
        {(team.data ?? []).map((m) => (
          <li key={m.userId} className="flex items-center justify-between py-2">
            <span>
              <span className="font-medium">{m.name}</span> <span className="text-neutral-600">· {ROLE_LABELS[m.role]}</span>
            </span>
            {canManage && (
              <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === m.userId} onClick={() => remove.mutate(m.userId)}>
                Retirer
              </Button>
            )}
          </li>
        ))}
        {team.data?.length === 0 && !job.hiringManager && <li className="py-2 text-neutral-600">Aucun membre pour le moment.</li>}
      </ul>
      {canManage && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (userId) add.mutate();
          }}
        >
          <div className="flex-1">
            <SelectField
              label="Ajouter un membre"
              name="userId"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              options={[{ value: '', label: 'Choisir…' }, ...candidates.map((m) => ({ value: m.userId, label: `${m.name} — ${ROLE_LABELS[m.role]}` }))]}
            />
          </div>
          <Button type="submit" variant="secondary" disabled={!userId} loading={add.isPending}>
            Ajouter
          </Button>
        </form>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger-700">{error}</p>}
    </Card>
  );
}

type Draft = Omit<ScorecardCriterion, 'key'> & { key?: string; uid: string };

function ScorecardEditor({ job, template, canEdit }: { job: JobDto; template: ScorecardTemplateDto; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const [criteria, setCriteria] = useState<Draft[]>(template.criteria.map((c) => ({ ...normalizeCriterion(c), uid: c.key })));
  const [hide, setHide] = useState(template.hideFeedbackUntilSubmitted);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api<ScorecardTemplateDto>('PUT', `/v1/jobs/${job.id}/scorecard-template`, {
        criteria: criteria.map(({ uid: _uid, ...c }) => c),
        hideFeedbackUntilSubmitted: hide,
      }),
    onSuccess: (t) => {
      queryClient.setQueryData(collabKeys.scorecardTemplate(job.id), t);
      setCriteria(t.criteria.map((c) => ({ ...normalizeCriterion(c), uid: c.key })));
      setErrors({});
      setSaved(true);
    },
    onError: (err) => setErrors(err instanceof ApiError ? { ...err.fields, _form: [err.message] } : { _form: ['Enregistrement impossible.'] }),
  });
  const update = (uid: string, patch: Partial<Draft>) => {
    setSaved(false);
    setCriteria((list) => list.map((c) => (c.uid === uid ? { ...c, ...patch } : c)));
  };
  const move = (index: number, delta: number) =>
    setCriteria((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item!);
      return next;
    });

  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Grille d’évaluation</h2>
      <p className="mb-4 mt-1 text-sm text-neutral-700">
        Version {template.version}. Chaque critère porte sur une compétence liée au poste et s’accompagne d’une définition. La même grille sert aux évaluations d’entretien et au Copilot IA. Les évaluations déjà commencées conservent leur version.
      </p>
      {errors._form && <Alert>{errors._form[0]}</Alert>}
      <ol className="mt-3 flex flex-col gap-3">
        {criteria.map((c, index) => {
          const warning = protectedTermIn(`${c.label} ${c.definition} ${c.evidence}`);
          return (
            <li key={c.uid} className="rounded-md border border-neutral-200 p-3">
              <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                <div className="flex flex-col gap-2">
                  <label className="text-sm font-medium text-neutral-900" htmlFor={`label-${c.uid}`}>
                    Critère {index + 1}
                  </label>
                  <input
                    id={`label-${c.uid}`}
                    value={c.label}
                    disabled={!canEdit}
                    maxLength={80}
                    onChange={(e) => update(c.uid, { label: e.target.value })}
                    aria-invalid={Boolean(errors[`criteria.${index}.label`]) || undefined}
                    className="h-9 rounded-md border border-neutral-300 px-3 text-sm focus:border-brand-600 focus:outline-none"
                  />
                  <label className="sr-only" htmlFor={`def-${c.uid}`}>
                    Définition du critère {index + 1}
                  </label>
                  <textarea
                    id={`def-${c.uid}`}
                    value={c.definition}
                    disabled={!canEdit}
                    rows={2}
                    maxLength={300}
                    placeholder="Ce qui est observé et attendu pour ce poste"
                    onChange={(e) => update(c.uid, { definition: e.target.value })}
                    className="rounded-md border border-neutral-300 px-3 py-2 text-sm focus:border-brand-600 focus:outline-none"
                  />
                  {(errors[`criteria.${index}.label`] ?? errors[`criteria.${index}.definition`]) && (
                    <p className="text-sm text-danger-700">{(errors[`criteria.${index}.label`] ?? errors[`criteria.${index}.definition`])![0]}</p>
                  )}
                  {warning && <p className="text-sm text-warning-800">Ce critère semble porter sur la personne et non sur le poste : il sera refusé.</p>}
                  <label className="text-xs font-medium text-neutral-800" htmlFor={`evidence-${c.uid}`}>
                    Éléments attendus dans le dossier (facultatif)
                  </label>
                  <input
                    id={`evidence-${c.uid}`}
                    value={c.evidence}
                    disabled={!canEdit}
                    maxLength={300}
                    placeholder="Ex. projets en production, technologies, contexte"
                    onChange={(e) => update(c.uid, { evidence: e.target.value })}
                    className="h-9 rounded-md border border-neutral-300 px-3 text-sm focus:border-brand-600 focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" className="size-4 accent-brand-700" disabled={!canEdit} checked={c.required} onChange={(e) => update(c.uid, { required: e.target.checked })} />
                      Obligatoire
                    </label>
                    <label className="flex items-center gap-2 text-sm" htmlFor={`stage-${c.uid}`}>
                      Évalué
                      <select
                        id={`stage-${c.uid}`}
                        value={c.stage}
                        disabled={!canEdit}
                        onChange={(e) => update(c.uid, { stage: e.target.value as CriterionStage })}
                        className="h-8 rounded-md border border-neutral-300 px-2 text-sm"
                      >
                        {CRITERION_STAGES.map((st) => (
                          <option key={st} value={st}>
                            {CRITERION_STAGE_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
                {canEdit && (
                  <div className="flex gap-1 md:flex-col">
                    <Button size="sm" variant="ghost" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Monter le critère ${c.label}`}>
                      ↑
                    </Button>
                    <Button size="sm" variant="ghost" disabled={index === criteria.length - 1} onClick={() => move(index, 1)} aria-label={`Descendre le critère ${c.label}`}>
                      ↓
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={criteria.length === 1}
                      onClick={() => setCriteria((l) => l.filter((x) => x.uid !== c.uid))}
                      aria-label={`Supprimer le critère ${c.label}`}
                    >
                      ✕
                    </Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {canEdit && (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="mt-2"
            disabled={criteria.length >= 12}
            onClick={() => setCriteria((l) => [...l, { uid: crypto.randomUUID(), label: '', definition: '', required: false, evidence: '', stage: 'both' }])}
          >
            + Ajouter un critère
          </Button>
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-700" checked={hide} onChange={(e) => setHide(e.target.checked)} />
            <span>
              Masquer les évaluations des autres jusqu’à ce que chacun ait soumis la sienne
              <span className="block text-neutral-600">Limite le biais d’ancrage. Toujours appliqué aux Interviewers.</span>
            </span>
          </label>
          <div className="mt-4 flex items-center gap-3">
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              Enregistrer la grille
            </Button>
            {saved && <p role="status" className="text-sm text-success-700">Grille enregistrée.</p>}
          </div>
        </>
      )}
    </Card>
  );
}

/** Onglet « Équipe et évaluation » d'une offre (US-06.1, US-06.2). */
export function JobTeamTab({ job }: { job: JobDto }) {
  const { data: me } = useMe();
  const template = useScorecardTemplate(job.id);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Team job={job} />
      {template.isPending ? (
        <Skeleton className="h-80 w-full" />
      ) : template.error ? (
        <Alert>{template.error.message}</Alert>
      ) : (
        <ScorecardEditor key={template.data.version} job={job} template={template.data} canEdit={hasPermission(me, 'jobs.update')} />
      )}
    </div>
  );
}
