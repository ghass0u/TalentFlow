'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUSES,
  EMPLOYMENT_TYPE_LABELS,
  WORKPLACE_TYPE_LABELS,
  type ApplicationCardDto,
  type JobDto,
  type Page,
} from '@talentflow/shared';
import { JobTeamTab } from '@/components/collaboration/job-team';
import { JobDistributionTab } from '@/components/recruiting/job-distribution';
import { AiPipelineBar } from '@/components/copilot/pipeline-bar';
import { AiMarkersContext, Kanban, type PipelineFilters } from '@/components/recruiting/kanban';
import { ApplicationStatusBadge, JobStatusBadge, StageBadge } from '@/components/recruiting/status';
import { Button, buttonStyles } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { TextAreaField } from '@/components/ui/field';
import { ActiveFilters, MultiSelect } from '@/components/ui/multi-select';
import { api, ApiError, qs } from '@/lib/api';
import { formatDate, formatRelative, formatSalary } from '@/lib/format';
import { useDebounced, useUrlFilters } from '@/lib/hooks';
import { keys, useJob, useSources, useTags } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

const MISSING_LABELS: Record<string, string> = {
  title: 'intitulé',
  description: 'description',
  location: 'localisation',
  employmentType: 'type de contrat',
};

type Tab = 'pipeline' | 'list' | 'team' | 'distribution' | 'details';
const TABS: { key: Tab; label: string }[] = [
  { key: 'pipeline', label: 'Pipeline' },
  { key: 'list', label: 'Liste' },
  { key: 'team', label: 'Équipe et évaluation' },
  { key: 'distribution', label: 'Diffusion' },
  { key: 'details', label: 'Détails' },
];

function LifecycleActions({ job }: { job: JobDto }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState('');
  const [copied, setCopied] = useState(false);

  const action = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api<JobDto>('POST', `/v1/jobs/${job.id}/${path}`, body ?? {}),
    onSuccess: (updated) => {
      setError(null);
      setClosing(false);
      queryClient.setQueryData(keys.job(job.id), updated);
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Action impossible.'),
  });
  const run = (path: string, body?: unknown) => action.mutate({ path, body });
  const canPublish = job.status === 'draft' || job.status === 'paused';

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap justify-end gap-2">
        {job.publicUrl && job.status === 'open' && (
          <Button
            variant="secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(new URL(job.publicUrl!, window.location.origin).toString());
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? 'Lien copié' : 'Copier le lien public'}
          </Button>
        )}
        {job.status === 'open' && (
          <Button variant="secondary" loading={action.isPending && action.variables?.path === 'pause'} onClick={() => run('pause')}>
            Suspendre
          </Button>
        )}
        {canPublish && (
          <Button
            loading={action.isPending && action.variables?.path === 'publish'}
            disabled={job.missingForPublish.length > 0}
            onClick={() => run('publish')}
          >
            {job.status === 'paused' ? 'Rouvrir' : 'Publier'}
          </Button>
        )}
        {job.status !== 'closed' && (
          <Button variant="secondary" onClick={() => setClosing(true)}>
            Clôturer
          </Button>
        )}
      </div>
      {canPublish && job.missingForPublish.length > 0 && (
        <p className="text-sm text-neutral-700">
          Pour publier, complétez : {job.missingForPublish.map((f) => MISSING_LABELS[f] ?? f).join(', ')}.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}

      <Dialog
        open={closing}
        onOpenChange={setClosing}
        title="Clôturer l’offre"
        description="L’offre disparaît de la page carrière et n’accepte plus de candidature. Les candidatures en cours restent consultables."
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            run('close', { reason });
          }}
        >
          <TextAreaField
            label="Motif de clôture"
            name="reason"
            rows={3}
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            hint="Par exemple : poste pourvu, budget annulé."
            className="min-h-20"
          />
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => setClosing(false)}>
              Annuler
            </Button>
            <Button type="submit" variant="danger" loading={action.isPending} disabled={!reason.trim()}>
              Clôturer l’offre
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function ApplicationsList({ job, filters, statuses }: { job: JobDto; filters: PipelineFilters; statuses: string[] }) {
  const [pages, setPages] = useState<string[]>([]);
  const query = useQuery({
    queryKey: ['jobs', job.id, 'applications', filters, statuses, pages],
    queryFn: async () => {
      const params = { q: filters.q, sourceIds: filters.sourceIds, tagIds: filters.tagIds, status: statuses, limit: 50 };
      const first = await api<Page<ApplicationCardDto>>('GET', `/v1/jobs/${job.id}/applications${qs(params)}`);
      const items = [...first.items];
      let next = first.nextCursor;
      for (const _ of pages) {
        if (!next) break;
        const page = await api<Page<ApplicationCardDto>>('GET', `/v1/jobs/${job.id}/applications${qs({ ...params, cursor: next })}`);
        items.push(...page.items);
        next = page.nextCursor;
      }
      return { items, next };
    },
    placeholderData: (prev) => prev,
  });

  if (query.isPending) return <Skeleton className="h-64 w-full" />;
  if (query.error) return <Alert title="Chargement impossible">{query.error.message}</Alert>;
  if (query.data.items.length === 0) {
    return <EmptyState title="Aucune candidature" description="Aucune candidature ne correspond à ces critères." />;
  }
  const stageById = new Map(job.stages.map((s) => [s.id, s]));

  return (
    <Card className="p-0">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Candidatures de l’offre {job.title}</caption>
        <thead className="border-b border-neutral-200 text-neutral-700">
          <tr>
            <th scope="col" className="px-6 py-3 font-medium">Candidat</th>
            <th scope="col" className="px-4 py-3 font-medium">Étape</th>
            <th scope="col" className="px-4 py-3 font-medium">Statut</th>
            <th scope="col" className="px-4 py-3 font-medium">Source</th>
            <th scope="col" className="px-4 py-3 font-medium">Candidature</th>
            <th scope="col" className="px-6 py-3 font-medium">Dans l’étape depuis</th>
          </tr>
        </thead>
        <tbody>
          {query.data.items.map((a) => {
            const stage = stageById.get(a.stageId);
            return (
              <tr key={a.id} className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50">
                <td className="px-6 py-3">
                  <Link href={`/app/applications/${a.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                    {a.candidateName}
                  </Link>
                  {a.headline && <p className="text-neutral-600">{a.headline}</p>}
                </td>
                <td className="px-4 py-3">{stage && <StageBadge label={stage.label} category={stage.category} />}</td>
                <td className="px-4 py-3">
                  <ApplicationStatusBadge status={a.status} />
                </td>
                <td className="px-4 py-3 text-neutral-700">{a.source ?? '—'}</td>
                <td className="px-4 py-3 text-neutral-700">{formatDate(a.appliedAt)}</td>
                <td className="px-6 py-3 text-neutral-700">{formatRelative(a.stageEnteredAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {query.data.next && (
        <div className="border-t border-neutral-200 p-3 text-center">
          <Button variant="ghost" size="sm" loading={query.isFetching} onClick={() => setPages((p) => [...p, String(p.length)])}>
            Afficher plus
          </Button>
        </div>
      )}
    </Card>
  );
}

function Details({ job }: { job: JobDto }) {
  const salary = formatSalary(job.salaryMin, job.salaryMax, job.currency, job.salaryPeriod);
  const rows: [string, string | null | undefined][] = [
    ['Type de contrat', EMPLOYMENT_TYPE_LABELS[job.employmentType]],
    ['Équipe', job.department],
    ['Localisation', job.location],
    ['Mode de travail', job.workplaceType ? WORKPLACE_TYPE_LABELS[job.workplaceType] : null],
    ['Rémunération', salary],
    ['Responsable', job.owner?.name],
    ['Hiring Manager', job.hiringManager?.name],
    ['Publiée le', job.publishedAt ? formatDate(job.publishedAt) : null],
    ['Clôturée le', job.closedAt ? `${formatDate(job.closedAt)}${job.closeReason ? ` — ${job.closeReason}` : ''}` : null],
  ];
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <Card>
        <h2 className="mb-3 text-heading-sm font-semibold">Description</h2>
        {job.description ? (
          <div className="whitespace-pre-line text-sm leading-6 text-neutral-900">{job.description}</div>
        ) : (
          <p className="text-sm text-neutral-600">Aucune description pour le moment.</p>
        )}
      </Card>
      <Card>
        <h2 className="mb-3 text-heading-sm font-semibold">Informations</h2>
        <dl className="flex flex-col gap-3 text-sm">
          {rows
            .filter(([, v]) => v)
            .map(([label, value]) => (
              <div key={label}>
                <dt className="text-neutral-600">{label}</dt>
                <dd className="text-neutral-950">{value}</dd>
              </div>
            ))}
        </dl>
        {job.publicUrl && (
          <p className="mt-4 text-sm">
            <a href={job.publicUrl} target="_blank" rel="noreferrer" className="font-medium text-brand-700 underline">
              Voir la page publique
            </a>
          </p>
        )}
      </Card>
    </div>
  );
}

export default function JobPage() {
  const { jobId } = useParams<{ jobId: string }>();
  const { data: me } = useMe();
  const job = useJob(jobId);
  const sources = useSources();
  const tags = useTags();
  const url = useUrlFilters(['tab', 'q', 'sourceIds', 'tagIds', 'status'] as const);
  const [search, setSearch] = useState(url.values.q);
  const q = useDebounced(search);
  const tab = (TABS.find((t) => t.key === url.values.tab)?.key ?? 'pipeline') as Tab;

  // Le texte saisi est synchronisé dans l'URL après le debounce.
  const urlQ = url.values.q;
  const setUrl = url.set;
  useEffect(() => {
    if (q !== urlQ) setUrl({ q });
  }, [q, urlQ, setUrl]);

  if (job.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-96" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }
  if (job.error) {
    return (
      <Alert title={job.error instanceof ApiError && job.error.status === 404 ? 'Offre introuvable' : 'Chargement impossible'}>
        {job.error instanceof ApiError && job.error.status === 404
          ? 'Cette offre n’existe pas ou vous n’y avez pas accès.'
          : job.error.message}
      </Alert>
    );
  }

  const j = job.data;
  const filters: PipelineFilters = { q, sourceIds: url.lists.sourceIds, tagIds: url.lists.tagIds };
  const canMove = hasPermission(me, 'pipeline.move');
  const canEdit = hasPermission(me, 'jobs.update');
  const canLifecycle = hasPermission(me, 'jobs.publish');
  const sourceName = (id: string) => sources.data?.find((s) => s.id === id)?.name ?? 'Source';
  const tagName = (id: string) => tags.data?.find((t) => t.id === id)?.label ?? 'Étiquette';

  return (
    <>
      <nav aria-label="Fil d’Ariane" className="mb-2 text-sm text-neutral-600">
        <Link href="/app/jobs" className="hover:text-brand-700 hover:underline">
          Offres
        </Link>{' '}
        / <span className="text-neutral-900">{j.title}</span>
      </nav>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-heading-lg font-semibold text-neutral-950">{j.title}</h1>
            <JobStatusBadge status={j.status} />
          </div>
          <p className="mt-1 text-sm text-neutral-700">
            {[EMPLOYMENT_TYPE_LABELS[j.employmentType], j.department, j.location].filter(Boolean).join(' · ')}
            {' · '}
            <span className="tabular">{j.activeApplications}</span> candidature(s) en cours
          </p>
        </div>
        <div className="flex items-start gap-2">
          {canEdit && (
            <Link href={`/app/jobs/${j.id}/edit`} className={buttonStyles('secondary')}>
              Modifier
            </Link>
          )}
          {canLifecycle && <LifecycleActions job={j} />}
        </div>
      </header>

      <div role="tablist" aria-label="Vues de l’offre" className="mb-4 flex gap-1 border-b border-neutral-200">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            type="button"
            aria-selected={tab === t.key}
            onClick={() => url.set({ tab: t.key === 'pipeline' ? '' : t.key })}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === t.key ? 'border-brand-700 text-brand-700' : 'border-transparent text-neutral-700 hover:text-neutral-950'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {(tab === 'pipeline' || tab === 'list') && (
        <div className="mb-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="pipeline-search">
              Rechercher un candidat
            </label>
            <input
              id="pipeline-search"
              type="search"
              placeholder="Rechercher un candidat…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 w-64 rounded-md border border-neutral-300 bg-surface px-3 text-sm placeholder:text-neutral-500 focus:border-brand-600 focus:outline-none"
            />
            <MultiSelect
              label="Source"
              options={(sources.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
              selected={url.lists.sourceIds}
              onChange={(v) => url.set({ sourceIds: v })}
            />
            <MultiSelect
              label="Étiquettes"
              options={(tags.data ?? []).map((t) => ({ value: t.id, label: t.label }))}
              selected={url.lists.tagIds}
              onChange={(v) => url.set({ tagIds: v })}
            />
            {tab === 'list' && (
              <MultiSelect
                label="Statut"
                options={APPLICATION_STATUSES.map((s) => ({ value: s, label: APPLICATION_STATUS_LABELS[s] }))}
                selected={url.lists.status}
                onChange={(v) => url.set({ status: v })}
              />
            )}
          </div>
          <ActiveFilters
            chips={[
              ...(q ? [{ key: 'q', label: `« ${q} »`, onRemove: () => setSearch('') }] : []),
              ...url.lists.sourceIds.map((id) => ({
                key: `s-${id}`,
                label: sourceName(id),
                onRemove: () => url.set({ sourceIds: url.lists.sourceIds.filter((v) => v !== id) }),
              })),
              ...url.lists.tagIds.map((id) => ({
                key: `t-${id}`,
                label: tagName(id),
                onRemove: () => url.set({ tagIds: url.lists.tagIds.filter((v) => v !== id) }),
              })),
              ...(tab === 'list'
                ? url.lists.status.map((s) => ({
                    key: `st-${s}`,
                    label: APPLICATION_STATUS_LABELS[s as keyof typeof APPLICATION_STATUS_LABELS] ?? s,
                    onRemove: () => url.set({ status: url.lists.status.filter((v) => v !== s) }),
                  }))
                : []),
            ]}
            onReset={() => {
              setSearch('');
              url.set({ q: '', sourceIds: '', tagIds: '', status: '' });
            }}
          />
        </div>
      )}

      {tab === 'pipeline' && (
        <>
          {!canMove && <p className="mb-3 text-sm text-neutral-700">Vue en lecture seule : l’équipe recrutement fait avancer les candidatures.</p>}
          <AiPipelineBar jobId={j.id}>{(markers) => (
            <AiMarkersContext.Provider value={markers}>
              <Kanban jobId={j.id} filters={filters} canMove={canMove && j.status !== 'closed'} />
            </AiMarkersContext.Provider>
          )}</AiPipelineBar>
        </>
      )}
      {tab === 'list' && <ApplicationsList job={j} filters={filters} statuses={url.lists.status} />}
      {tab === 'team' && <JobTeamTab job={j} />}
      {tab === 'distribution' && <JobDistributionTab jobId={j.id} />}
      {tab === 'details' && <Details job={j} />}
    </>
  );
}
