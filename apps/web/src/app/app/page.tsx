'use client';

import Link from 'next/link';
import { PageHeader } from '@/components/layout/app-shell';
import { JobStatusBadge } from '@/components/recruiting/status';
import { buttonStyles } from '@/components/ui/button';
import { Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { useJobs } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

export default function OverviewPage() {
  const { data: me } = useMe();
  const firstName = me?.user.name.split(' ')[0];
  const canReadJobs = hasPermission(me, 'jobs.read');
  const jobs = useJobs(canReadJobs);
  const active = (jobs.data ?? []).filter((j) => j.status === 'open' || j.status === 'paused');
  const inProgress = active.reduce((n, j) => n + j.activeApplications, 0);

  return (
    <>
      <PageHeader title={`Bonjour ${firstName ?? ''}`.trim()} description={`Vue d’ensemble de ${me?.tenant.name ?? 'votre espace'}`} />
      <div className="grid max-w-5xl gap-6 md:grid-cols-2">
        {canReadJobs ? (
          <Card>
            <div className="flex items-baseline justify-between">
              <h2 className="text-heading-sm font-semibold">Recrutements actifs</h2>
              {active.length > 0 && (
                <p className="text-sm text-neutral-700">
                  <span className="tabular font-semibold text-neutral-950">{inProgress}</span> candidature(s) en cours
                </p>
              )}
            </div>
            <div className="mt-4">
              {jobs.isPending ? (
                <Skeleton className="h-24 w-full" />
              ) : active.length === 0 ? (
                <EmptyState
                  title="Aucune offre active"
                  description="Créez une offre puis publiez-la pour recevoir des candidatures."
                  action={
                    hasPermission(me, 'jobs.create') ? (
                      <Link href="/app/jobs/new" className={buttonStyles()}>
                        Nouvelle offre
                      </Link>
                    ) : undefined
                  }
                />
              ) : (
                <ul className="flex flex-col divide-y divide-neutral-100">
                  {active.map((j) => (
                    <li key={j.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <Link href={`/app/jobs/${j.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                          {j.title}
                        </Link>
                        <p className="text-sm text-neutral-600">
                          <span className="tabular">{j.activeApplications}</span> en cours
                        </p>
                      </div>
                      <JobStatusBadge status={j.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        ) : (
          <Card>
            <h2 className="text-heading-sm font-semibold">Vos entretiens</h2>
            <div className="mt-4">
              <EmptyState
                title="Aucun entretien assigné"
                description="Les entretiens et les scorecards à remplir apparaîtront ici avec le Lot 2."
              />
            </div>
          </Card>
        )}
        <Card>
          <h2 className="text-heading-sm font-semibold">Votre équipe</h2>
          <div className="mt-4">
            <EmptyState
              title="Invitez votre équipe recrutement"
              description="Recruteurs, Hiring Managers et Interviewers accèdent uniquement à ce dont ils ont besoin."
              action={
                hasPermission(me, 'members.invite') ? (
                  <Link href="/app/settings/members" className={buttonStyles()}>
                    Inviter un membre
                  </Link>
                ) : undefined
              }
            />
          </div>
        </Card>
      </div>
    </>
  );
}
