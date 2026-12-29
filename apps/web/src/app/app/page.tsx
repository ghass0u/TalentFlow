'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { INTERVIEW_KIND_LABELS, type InterviewSummaryDto, type Page } from '@talentflow/shared';
import { InterviewStatusBadge } from '@/components/collaboration/interview-status';
import { PageHeader } from '@/components/layout/app-shell';
import { JobStatusBadge } from '@/components/recruiting/status';
import { buttonStyles } from '@/components/ui/button';
import { Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { formatInterviewSlot } from '@/lib/collaboration';
import { useJobs } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

export default function OverviewPage() {
  const { data: me } = useMe();
  const firstName = me?.user.name.split(' ')[0];
  const canReadJobs = hasPermission(me, 'jobs.read');
  const jobs = useJobs(canReadJobs);
  const active = (jobs.data ?? []).filter((j) => j.status === 'open' || j.status === 'paused');
  const inProgress = active.reduce((n, j) => n + j.activeApplications, 0);
  const upcoming = useQuery({
    queryKey: ['interviews', 'overview', 'upcoming'],
    queryFn: () => api<Page<InterviewSummaryDto>>('GET', '/v1/interviews?when=upcoming&mine=true&limit=5'),
    enabled: hasPermission(me, 'interviews.read'),
  });
  const toEvaluate = useQuery({
    queryKey: ['interviews', 'overview', 'past'],
    queryFn: () => api<Page<InterviewSummaryDto>>('GET', '/v1/interviews?when=past&mine=true&limit=50'),
    enabled: hasPermission(me, 'interviews.read'),
    select: (page) => page.items.filter((i) => i.phase === 'past' && i.myScorecard !== 'submitted'),
  });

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
        ) : null}
        <Card>
          <div className="flex items-baseline justify-between">
            <h2 className="text-heading-sm font-semibold">Vos prochains entretiens</h2>
            <Link href="/app/interviews" className="text-sm font-medium text-brand-700 hover:underline">
              Tout voir
            </Link>
          </div>
          <div className="mt-4">
            {upcoming.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : (upcoming.data?.items ?? []).length === 0 ? (
              <EmptyState title="Aucun entretien à venir" description="Les entretiens auxquels vous participez apparaîtront ici." />
            ) : (
              <ul className="flex flex-col divide-y divide-neutral-100">
                {upcoming.data!.items.map((i) => (
                  <li key={i.id} className="py-2.5">
                    <Link href={`/app/interviews/${i.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                      {i.candidate.name}
                    </Link>
                    <p className="text-sm text-neutral-600">
                      {formatInterviewSlot(i.startAt, i.endAt, i.timezone)} · {INTERVIEW_KIND_LABELS[i.kind]} · {i.job.title}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
        {(toEvaluate.data ?? []).length > 0 && (
          <Card>
            <h2 className="text-heading-sm font-semibold">Évaluations à rendre</h2>
            <ul className="mt-4 flex flex-col divide-y divide-neutral-100">
              {toEvaluate.data!.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <Link href={`/app/interviews/${i.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                      {i.candidate.name}
                    </Link>
                    <p className="text-sm text-neutral-600">
                      {formatInterviewSlot(i.startAt, i.endAt, i.timezone)} · {i.job.title}
                    </p>
                  </div>
                  <InterviewStatusBadge interview={i} />
                </li>
              ))}
            </ul>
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
