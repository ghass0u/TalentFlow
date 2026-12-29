'use client';

import Link from 'next/link';
import { EMPLOYMENT_TYPE_LABELS, JOB_STATUS_LABELS, JOB_STATUSES, type JobStatus } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { JobStatusBadge } from '@/components/recruiting/status';
import { buttonStyles } from '@/components/ui/button';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { formatRelative } from '@/lib/format';
import { useUrlFilters } from '@/lib/hooks';
import { useJobs } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

export default function JobsPage() {
  const { data: me } = useMe();
  const jobs = useJobs();
  const filters = useUrlFilters(['status'] as const);
  const status = filters.values.status as JobStatus | '';
  const canCreate = hasPermission(me, 'jobs.create');

  const visible = (jobs.data ?? []).filter((j) => !status || j.status === status);
  const counts = Object.fromEntries(JOB_STATUSES.map((s) => [s, (jobs.data ?? []).filter((j) => j.status === s).length]));

  return (
    <>
      <PageHeader
        title="Offres"
        description={canCreate ? 'Créez, publiez et pilotez vos recrutements.' : 'Les recrutements auxquels vous êtes associé·e.'}
        action={
          canCreate ? (
            <Link href="/app/jobs/new" className={buttonStyles()}>
              Nouvelle offre
            </Link>
          ) : undefined
        }
      />

      <nav aria-label="Filtrer par statut" className="mb-4 flex flex-wrap gap-2">
        {[['', 'Toutes'] as const, ...JOB_STATUSES.map((s) => [s, JOB_STATUS_LABELS[s]] as const)].map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={status === value}
            onClick={() => filters.set({ status: value })}
            className={`h-8 rounded-full px-3 text-sm font-medium ${status === value ? 'bg-primary text-on-primary' : 'bg-surface text-neutral-700 ring-1 ring-neutral-300 hover:bg-neutral-100'}`}
          >
            {label}
            {value && <span className="tabular ml-1 opacity-80">{counts[value]}</span>}
          </button>
        ))}
      </nav>

      <Card className="p-0">
        {jobs.isPending ? (
          <div className="flex flex-col gap-3 p-6">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : jobs.error ? (
          <div className="p-6">
            <Alert title="Chargement impossible">{jobs.error.message}</Alert>
          </div>
        ) : visible.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={status ? 'Aucune offre avec ce statut' : 'Aucune offre pour le moment'}
              description={
                status
                  ? 'Changez de filtre pour voir les autres offres.'
                  : canCreate
                    ? 'Créez votre première offre : elle reste en brouillon tant que vous ne la publiez pas.'
                    : 'Aucune offre ne vous est assignée pour le moment.'
              }
              action={
                canCreate && !status ? (
                  <Link href="/app/jobs/new" className={buttonStyles()}>
                    Nouvelle offre
                  </Link>
                ) : undefined
              }
            />
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Liste des offres</caption>
            <thead className="border-b border-neutral-200 text-neutral-700">
              <tr>
                <th scope="col" className="px-6 py-3 font-medium">Offre</th>
                <th scope="col" className="px-4 py-3 font-medium">Statut</th>
                <th scope="col" className="px-4 py-3 text-right font-medium">En cours</th>
                <th scope="col" className="px-4 py-3 font-medium">Responsable</th>
                <th scope="col" className="px-4 py-3 font-medium">Hiring Manager</th>
                <th scope="col" className="px-6 py-3 font-medium">Mise à jour</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((j) => (
                <tr key={j.id} className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50">
                  <td className="px-6 py-3">
                    <Link href={`/app/jobs/${j.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                      {j.title}
                    </Link>
                    <p className="text-neutral-600">
                      {[EMPLOYMENT_TYPE_LABELS[j.employmentType], j.department, j.location].filter(Boolean).join(' · ')}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <JobStatusBadge status={j.status} />
                  </td>
                  <td className="tabular px-4 py-3 text-right">{j.activeApplications}</td>
                  <td className="px-4 py-3 text-neutral-700">{j.owner?.name ?? '—'}</td>
                  <td className="px-4 py-3 text-neutral-700">{j.hiringManager?.name ?? '—'}</td>
                  <td className="px-6 py-3 text-neutral-700" title={new Date(j.updatedAt).toLocaleString('fr-FR')}>
                    {formatRelative(j.updatedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
