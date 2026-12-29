'use client';

import { CandidatePrivacyCard } from '@/components/governance/candidate-privacy';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { z } from 'zod';
import {
  ACCEPTED_CV_MIME,
  MAX_CV_BYTES,
  REJECTION_REASONS,
  updateCandidateSchema,
  WITHDRAWAL_REASONS,
  type CandidateApplicationDto,
  type CandidateDto,
  type DuplicateMatchDto,
  type StageDto,
  type UpdateCandidateInput,
} from '@talentflow/shared';
import { ReasonDialog } from '@/components/recruiting/move-dialog';
import { ApplicationStatusBadge, Avatar, StageBadge } from '@/components/recruiting/status';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { ActionMenu } from '@/components/ui/menu';
import { api, ApiError } from '@/lib/api';
import { formatBytes, formatDate, formatDateTime, formatRelative } from '@/lib/format';
import { emptyToNull, useForm } from '@/lib/forms';
import { keys, useJob, useJobs, useSources } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

const REASON_LABELS: Record<string, string> = { ...REJECTION_REASONS, ...WITHDRAWAL_REASONS };

function useCandidate(id: string) {
  return useQuery({ queryKey: keys.candidate(id), queryFn: () => api<CandidateDto>('GET', `/v1/candidates/${id}`) });
}

function useInvalidateCandidate(id: string) {
  const queryClient = useQueryClient();
  return (data?: CandidateDto) => {
    if (data) queryClient.setQueryData(keys.candidate(id), data);
    void queryClient.invalidateQueries({ queryKey: keys.candidate(id) });
    void queryClient.invalidateQueries({ queryKey: [...keys.candidates, 'search'] });
    void queryClient.invalidateQueries({ queryKey: keys.jobs });
  };
}

// ─── Modification (verrou optimiste) ──────────────────────────────────────────

function EditDialog({ candidate, open, onClose }: { candidate: CandidateDto; open: boolean; onClose: () => void }) {
  const refresh = useInvalidateCandidate(candidate.id);
  const [conflict, setConflict] = useState(false);
  const { formRef, errors, formError, submitting, handleSubmit } = useForm(
    updateCandidateSchema as z.ZodType<UpdateCandidateInput>,
    async (values) => {
      try {
        const updated = await api<CandidateDto>('PATCH', `/v1/candidates/${candidate.id}`, values);
        refresh(updated);
        onClose();
      } catch (err) {
        if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
          setConflict(true);
          return;
        }
        throw err;
      }
    },
    {
      transform: (raw) => ({
        ...emptyToNull(['email', 'phone', 'headline', 'city', 'country', 'linkedinUrl'])(raw),
        version: candidate.version,
      }),
    },
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Modifier le profil" wide>
      {conflict ? (
        <div className="flex flex-col gap-4">
          <Alert tone="warning" title="Le profil a été modifié entre-temps">
            Quelqu’un d’autre a enregistré des changements pendant que vous éditiez. Rechargez le profil pour voir la dernière version, puis
            reprenez votre modification.
          </Alert>
          <div className="flex justify-end">
            <Button
              onClick={() => {
                setConflict(false);
                refresh();
                onClose();
              }}
            >
              Recharger le profil
            </Button>
          </div>
        </div>
      ) : (
        <form ref={formRef} onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          {formError && <Alert>{formError}</Alert>}
          <div className="grid gap-4 md:grid-cols-2">
            <TextField label="Prénom" name="firstName" defaultValue={candidate.firstName} required errors={errors.firstName} />
            <TextField label="Nom" name="lastName" defaultValue={candidate.lastName} required errors={errors.lastName} />
            <TextField label="Email" name="email" type="email" defaultValue={candidate.email ?? ''} errors={errors.email} />
            <TextField label="Téléphone" name="phone" type="tel" defaultValue={candidate.phone ?? ''} errors={errors.phone} />
            <TextField label="Intitulé actuel" name="headline" defaultValue={candidate.headline ?? ''} errors={errors.headline} />
            <TextField label="Ville" name="city" defaultValue={candidate.city ?? ''} errors={errors.city} />
            <TextField label="Pays" name="country" defaultValue={candidate.country ?? ''} errors={errors.country} />
            <TextField label="Profil LinkedIn" name="linkedinUrl" type="url" defaultValue={candidate.linkedinUrl ?? ''} errors={errors.linkedinUrl} />
          </div>
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" loading={submitting}>
              Enregistrer
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

// ─── Candidatures ─────────────────────────────────────────────────────────────

function ApplicationRow({
  application,
  candidateId,
  candidateName,
  canMove,
  highlighted,
}: {
  application: CandidateApplicationDto;
  candidateId: string;
  candidateName: string;
  canMove: boolean;
  highlighted: boolean;
}) {
  const refresh = useInvalidateCandidate(candidateId);
  const queryClient = useQueryClient();
  const job = useJob(application.job.id);
  const [reasonFor, setReasonFor] = useState<StageDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const move = useMutation({
    mutationFn: (input: { to: StageDto; reason?: string; comment?: string }) =>
      api('POST', `/v1/applications/${application.id}/stage-transitions`, {
        toStageId: input.to.id,
        expectedVersion: application.version,
        reason: input.reason,
        comment: input.comment || undefined,
      }),
    onSuccess: () => {
      setError(null);
      setReasonFor(null);
      void queryClient.invalidateQueries({ queryKey: ['jobs', application.job.id] });
    },
    onError: (err) =>
      setError(
        err instanceof ApiError && err.code === 'VERSION_CONFLICT'
          ? 'Cette candidature a été modifiée entre-temps. Les informations ont été rechargées.'
          : err instanceof Error
            ? err.message
            : 'Déplacement impossible.',
      ),
    onSettled: () => refresh(),
  });
  const stages = job.data?.stages ?? [];
  const select = (to: StageDto) => {
    if (to.category === 'rejected' || to.category === 'withdrawn') setReasonFor(to);
    else move.mutate({ to });
  };

  return (
    <li className={`rounded-md border p-4 ${highlighted ? 'border-brand-600 bg-brand-50/40' : 'border-neutral-200'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href={`/app/applications/${application.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
            {application.job.title}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-neutral-700">
            <StageBadge label={application.stage.label} category={application.stage.category} />
            {application.status !== 'active' && <ApplicationStatusBadge status={application.status} />}
            <span>
              Candidature du {formatDate(application.appliedAt)}
              {application.source ? ` · ${application.source}` : ''}
            </span>
          </div>
          {application.outcomeReason && REASON_LABELS[application.outcomeReason] && (
            <p className="mt-1 text-sm text-neutral-700">Motif : {REASON_LABELS[application.outcomeReason]}</p>
          )}
        </div>
        {canMove && application.job.status !== 'closed' && (
          <ActionMenu
            label={`Déplacer la candidature ${application.job.title}`}
            trigger={
              <Button variant="secondary" size="sm" disabled={!stages.length} loading={move.isPending}>
                {application.status === 'active' ? 'Déplacer vers…' : 'Rouvrir…'}
              </Button>
            }
            sections={[
              {
                items: stages
                  .filter((s) => s.id !== application.stage.id)
                  .filter((s) => application.status === 'active' || !s.isTerminal)
                  .map((s) => ({
                    label: s.label,
                    onSelect: () => select(s),
                    danger: s.category === 'rejected',
                    disabled: s.category === 'hired' && application.stage.category !== 'offer',
                    hint: s.category === 'hired' && application.stage.category !== 'offer' ? 'Passer d’abord par « Offre »' : undefined,
                  })),
              },
            ]}
          />
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger-700">{error}</p>}
      <ReasonDialog
        stage={reasonFor}
        candidateName={candidateName}
        pending={move.isPending}
        onCancel={() => setReasonFor(null)}
        onConfirm={(reason, comment) => reasonFor && move.mutate({ to: reasonFor, reason, comment })}
      />
    </li>
  );
}

function AddApplicationDialog({ candidate, open, onClose }: { candidate: CandidateDto; open: boolean; onClose: () => void }) {
  const jobs = useJobs();
  const sources = useSources();
  const refresh = useInvalidateCandidate(candidate.id);
  const [jobId, setJobId] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const activeJobIds = new Set(candidate.applications.filter((a) => a.status === 'active').map((a) => a.job.id));
  const available = (jobs.data ?? []).filter((j) => (j.status === 'open' || j.status === 'paused') && !activeJobIds.has(j.id));
  const add = useMutation({
    mutationFn: () => api('POST', `/v1/candidates/${candidate.id}/applications`, { jobId, sourceId }),
    onSuccess: () => {
      refresh();
      setJobId('');
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Ajout impossible.'),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Ajouter à une offre">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (jobId && sourceId) add.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        {available.length === 0 ? (
          <p className="text-sm text-neutral-700">Aucune offre ouverte disponible pour ce profil.</p>
        ) : (
          <>
            <SelectField
              label="Offre"
              name="jobId"
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              options={[{ value: '', label: 'Choisir…' }, ...available.map((j) => ({ value: j.id, label: j.title }))]}
            />
            <SelectField
              label="Source"
              name="sourceId"
              value={sourceId}
              onChange={(e) => setSourceId(e.target.value)}
              options={[{ value: '', label: 'Choisir…' }, ...(sources.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
            />
          </>
        )}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={!jobId || !sourceId} loading={add.isPending}>
            Ajouter
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ─── Étiquettes et documents ──────────────────────────────────────────────────

function Tags({ candidate, canEdit }: { candidate: CandidateDto; canEdit: boolean }) {
  const refresh = useInvalidateCandidate(candidate.id);
  const queryClient = useQueryClient();
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const onDone = () => {
    refresh();
    void queryClient.invalidateQueries({ queryKey: keys.tags });
  };
  const add = useMutation({
    mutationFn: () => api('POST', `/v1/candidates/${candidate.id}/tags`, { label }),
    onSuccess: () => {
      setLabel('');
      setError(null);
      onDone();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Ajout impossible.'),
  });
  const remove = useMutation({
    mutationFn: (tagId: string) => api('DELETE', `/v1/candidates/${candidate.id}/tags/${tagId}`),
    onSuccess: onDone,
  });

  return (
    <Card>
      <h2 className="mb-3 text-heading-sm font-semibold">Étiquettes</h2>
      {candidate.tags.length === 0 && <p className="mb-3 text-sm text-neutral-600">Aucune étiquette.</p>}
      <ul className="mb-3 flex flex-wrap gap-2">
        {candidate.tags.map((t) => (
          <li key={t.id} className="inline-flex h-7 items-center gap-1 rounded-full bg-neutral-100 pl-3 pr-1 text-xs font-medium text-neutral-900">
            {t.label}
            {canEdit && (
              <button
                type="button"
                aria-label={`Retirer l’étiquette ${t.label}`}
                onClick={() => remove.mutate(t.id)}
                className="grid size-5 place-items-center rounded-full hover:bg-neutral-200"
              >
                <span aria-hidden>✕</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim()) add.mutate();
          }}
        >
          <label htmlFor="new-tag" className="sr-only">
            Nouvelle étiquette
          </label>
          <input
            id="new-tag"
            value={label}
            maxLength={40}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Ajouter une étiquette"
            className="h-9 min-w-0 flex-1 rounded-md border border-neutral-300 px-3 text-sm focus:border-brand-600 focus:outline-none"
          />
          <Button type="submit" size="sm" variant="secondary" loading={add.isPending} className="h-9">
            Ajouter
          </Button>
        </form>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger-700">{error}</p>}
    </Card>
  );
}

function Documents({ candidate, canEdit }: { candidate: CandidateDto; canEdit: boolean }) {
  const refresh = useInvalidateCandidate(candidate.id);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.set('cv', file);
      return api('POST', `/v1/candidates/${candidate.id}/documents`, body);
    },
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Envoi impossible.'),
    onSettled: () => {
      if (input.current) input.current.value = '';
    },
  });

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-heading-sm font-semibold">Documents</h2>
        {canEdit && (
          <>
            <input
              ref={input}
              type="file"
              className="sr-only"
              id="doc-upload"
              accept={Object.keys(ACCEPTED_CV_MIME).join(',') + ',.pdf,.docx'}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > MAX_CV_BYTES) {
                  setError('Le fichier dépasse 20 Mo.');
                  return;
                }
                upload.mutate(file);
              }}
            />
            <Button size="sm" variant="secondary" loading={upload.isPending} onClick={() => input.current?.click()}>
              Ajouter un CV
            </Button>
          </>
        )}
      </div>
      {error && <p role="alert" className="mb-2 text-sm text-danger-700">{error}</p>}
      {candidate.documents.length === 0 ? (
        <p className="text-sm text-neutral-600">Aucun document. Formats acceptés : PDF ou DOCX, 20 Mo maximum.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-neutral-100">
          {candidate.documents.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium text-neutral-950" title={d.filename}>
                  {d.filename}
                </p>
                <p className="text-xs text-neutral-600">
                  {ACCEPTED_CV_MIME[d.mimeType as keyof typeof ACCEPTED_CV_MIME] ?? 'Fichier'} · {formatBytes(d.size)} · {formatDate(d.createdAt)}
                </p>
              </div>
              {d.scanStatus === 'clean' ? (
                <a
                  href={`/api/v1/candidates/${candidate.id}/documents/${d.id}/download`}
                  className="shrink-0 font-medium text-brand-700 underline-offset-2 hover:underline"
                >
                  Télécharger
                </a>
              ) : (
                <Badge tone={d.scanStatus === 'infected' ? 'danger' : 'neutral'}>{d.scanStatus === 'infected' ? 'Bloqué' : 'Analyse…'}</Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ─── Fusion de doublons ───────────────────────────────────────────────────────

function MergeDialog({ candidate, open, onClose }: { candidate: CandidateDto; open: boolean; onClose: () => void }) {
  const refresh = useInvalidateCandidate(candidate.id);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const duplicates = useQuery({
    queryKey: [...keys.candidate(candidate.id), 'duplicates'],
    queryFn: () => api<DuplicateMatchDto[]>('GET', `/v1/candidates/${candidate.id}/duplicates`),
    enabled: open,
  });
  const merge = useMutation({
    mutationFn: () => api<CandidateDto>('POST', `/v1/candidates/${candidate.id}/merge`, { duplicateId: selected }),
    onSuccess: (data) => {
      refresh(data);
      setSelected(null);
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Fusion impossible.'),
  });
  const name = `${candidate.firstName} ${candidate.lastName}`;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Fusionner un doublon"
      description={`Le doublon sélectionné sera rattaché au profil de ${name} : ses candidatures, documents et étiquettes y seront transférés. Les informations de ${name} sont conservées.`}
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        {duplicates.isPending ? (
          <Skeleton className="h-16 w-full" />
        ) : (duplicates.data ?? []).length === 0 ? (
          <p className="text-sm text-neutral-700">Aucun doublon probable trouvé (même email ou même nom).</p>
        ) : (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Profil à fusionner dans celui-ci</legend>
            {(duplicates.data ?? []).map((d) => (
              <label key={d.id} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-2 text-sm hover:bg-neutral-100">
                <input type="radio" name="duplicate" className="mt-0.5 size-4 accent-brand-700" checked={selected === d.id} onChange={() => setSelected(d.id)} />
                <span>
                  <span className="font-medium">{d.name}</span>
                  <span className="block text-neutral-600">
                    {[d.email, d.headline].filter(Boolean).join(' · ')} — {d.match === 'email' ? 'même email' : 'même nom'}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <p className="text-xs text-neutral-600">Opération tracée dans le journal d’audit. Elle ne peut pas être annulée depuis l’interface.</p>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="danger" disabled={!selected} loading={merge.isPending} onClick={() => merge.mutate()}>
            Fusionner
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function CandidatePage() {
  const { candidateId } = useParams<{ candidateId: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const { data: me } = useMe();
  const candidate = useCandidate(candidateId);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [merging, setMerging] = useState(false);

  if (candidate.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-16 w-96" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (candidate.error) {
    const notFound = candidate.error instanceof ApiError && candidate.error.status === 404;
    return (
      <Alert title={notFound ? 'Profil introuvable' : 'Chargement impossible'}>
        {notFound ? 'Ce profil n’existe pas, a été fusionné, ou vous n’y avez pas accès.' : candidate.error.message}
      </Alert>
    );
  }

  const c = candidate.data;
  const name = `${c.firstName} ${c.lastName}`;
  const canEdit = c.canEdit;
  const canMove = hasPermission(me, 'pipeline.move');
  const canMerge = hasPermission(me, 'candidates.merge');
  const canApply = hasPermission(me, 'applications.write');
  const contactHidden = c.email === undefined;

  return (
    <>
      <nav aria-label="Fil d’Ariane" className="mb-2 text-sm text-neutral-600">
        <button type="button" onClick={() => router.back()} className="hover:text-brand-700 hover:underline">
          ← Retour
        </button>
      </nav>

      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={name} size="lg" />
          <div>
            <h1 className="text-heading-lg font-semibold text-neutral-950">{name}</h1>
            <p className="text-sm text-neutral-700">{[c.headline, c.city, c.country].filter(Boolean).join(' · ') || 'Aucun intitulé'}</p>
          </div>
        </div>
        <div className="flex gap-2">
          {canMerge && (
            <Button variant="secondary" onClick={() => setMerging(true)}>
              Fusionner un doublon
            </Button>
          )}
          {canEdit && <Button onClick={() => setEditing(true)}>Modifier</Button>}
        </div>
      </header>

      {c.privacy?.status === 'to_inform' && (
        <div className="mb-6">
          <Alert tone="warning" title="Personne à informer">
            Ce profil a été ajouté manuellement. Informez la personne de la collecte de ses données (notice de confidentialité) dans le mois
            suivant l’ajout.
          </Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-6">
          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-heading-sm font-semibold">Candidatures</h2>
              {canApply && (
                <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                  Ajouter à une offre
                </Button>
              )}
            </div>
            {c.applications.length === 0 ? (
              <EmptyState title="Aucune candidature" description="Ce profil n’est rattaché à aucune offre pour le moment." />
            ) : (
              <ul className="flex flex-col gap-3">
                {c.applications.map((a) => (
                  <ApplicationRow
                    key={a.id}
                    application={a}
                    candidateId={c.id}
                    candidateName={name}
                    canMove={canMove}
                    highlighted={params.get('application') === a.id}
                  />
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <h2 className="mb-4 text-heading-sm font-semibold">Historique</h2>
            {c.timeline.length === 0 ? (
              <p className="text-sm text-neutral-600">Aucun évènement.</p>
            ) : (
              <ol className="relative flex flex-col gap-4 border-l border-neutral-200 pl-5">
                {c.timeline.map((e) => (
                  <li key={e.id} className="relative">
                    <span aria-hidden className="absolute -left-[25px] top-1.5 size-2.5 rounded-full border-2 border-surface bg-brand-600" />
                    <p className="text-sm text-neutral-950">{e.summary}</p>
                    {e.detail && <p className="text-sm text-neutral-700">{e.detail}</p>}
                    <p className="text-xs text-neutral-600">
                      <time dateTime={e.at} title={formatDateTime(e.at)}>
                        {formatRelative(e.at)}
                      </time>
                      {e.actor ? ` · ${e.actor.name}` : ''}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <aside className="flex flex-col gap-6">
          <Card>
            <h2 className="mb-3 text-heading-sm font-semibold">Contact</h2>
            {contactHidden ? (
              <p className="text-sm text-neutral-700">Les coordonnées sont réservées à l’équipe recrutement.</p>
            ) : (
              <dl className="flex flex-col gap-3 text-sm">
                <div>
                  <dt className="text-neutral-600">Email</dt>
                  <dd>{c.email ? <a href={`mailto:${c.email}`} className="text-brand-700 underline-offset-2 hover:underline">{c.email}</a> : '—'}</dd>
                </div>
                <div>
                  <dt className="text-neutral-600">Téléphone</dt>
                  <dd className="tabular">{c.phone ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-neutral-600">LinkedIn</dt>
                  <dd>
                    {c.linkedinUrl ? (
                      <a href={c.linkedinUrl} target="_blank" rel="noreferrer noopener" className="break-all text-brand-700 underline-offset-2 hover:underline">
                        Voir le profil
                      </a>
                    ) : (
                      '—'
                    )}
                  </dd>
                </div>
              </dl>
            )}
          </Card>
          <Documents candidate={c} canEdit={canEdit} />
          <Tags candidate={c} canEdit={canEdit} />
          {hasPermission(me, 'privacy.read') ? (
            <CandidatePrivacyCard candidate={c} canManage={hasPermission(me, 'privacy.manage')} />
          ) : (
            c.privacy && (
            <Card>
              <h2 className="mb-3 text-heading-sm font-semibold">Données personnelles</h2>
              <dl className="flex flex-col gap-2 text-sm">
                <div>
                  <dt className="text-neutral-600">Information</dt>
                  <dd>{c.privacy.status === 'informed' ? `Informée${c.privacy.noticeVersion ? ` (notice ${c.privacy.noticeVersion})` : ''}` : 'À informer'}</dd>
                </div>
                <div>
                  <dt className="text-neutral-600">Vivier</dt>
                  <dd>{c.privacy.poolConsent ? 'Accepte d’être recontactée pour d’autres postes' : 'Pas de consentement vivier'}</dd>
                </div>
              </dl>
            </Card>
            )
          )}
        </aside>
      </div>

      {canEdit && <EditDialog key={c.version} candidate={c} open={editing} onClose={() => setEditing(false)} />}
      {canApply && <AddApplicationDialog candidate={c} open={adding} onClose={() => setAdding(false)} />}
      {canMerge && <MergeDialog candidate={c} open={merging} onClose={() => setMerging(false)} />}
    </>
  );
}
