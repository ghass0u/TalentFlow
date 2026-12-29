'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { INTERVIEW_KIND_LABELS, type InterviewSummaryDto, type Page } from '@talentflow/shared';
import { InterviewStatusBadge } from '@/components/collaboration/interview-status';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { api, qs } from '@/lib/api';
import { collabKeys } from '@/lib/collaboration';
import { useUrlFilters } from '@/lib/hooks';
import { hasPermission, useMe } from '@/lib/session';

function dayLabel(iso: string, tz: string) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
}

/** Entretiens à venir et passés (US-07.1) ; un Interviewer ne voit que les siens. */
export default function InterviewsPage() {
  const { data: me } = useMe();
  const url = useUrlFilters(['when', 'scope'] as const);
  const when = url.values.when === 'past' ? 'past' : 'upcoming';
  const canSeeAll = hasPermission(me, 'interviews.manage');
  const mine = !canSeeAll || url.values.scope !== 'all';
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const list = useInfiniteQuery({
    queryKey: [...collabKeys.interviews, when, mine],
    queryFn: ({ pageParam }) => api<Page<InterviewSummaryDto>>('GET', `/v1/interviews${qs({ when, mine: mine ? 'true' : '', cursor: pageParam, limit: 50 })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const groups = new Map<string, InterviewSummaryDto[]>();
  for (const i of items) {
    const key = dayLabel(i.startAt, tz);
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const time = (iso: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

  return (
    <>
      <PageHeader title="Entretiens" description={mine ? 'Les entretiens auxquels vous participez.' : 'Tous les entretiens de l’espace.'} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Période" className="flex gap-1 rounded-md bg-neutral-100 p-1">
          {(
            [
              ['upcoming', 'À venir'],
              ['past', 'Passés et annulés'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={when === key}
              onClick={() => url.set({ when: key === 'upcoming' ? '' : key })}
              className={`h-8 rounded px-3 text-sm font-medium ${when === key ? 'bg-surface text-neutral-950 shadow-sm' : 'text-neutral-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {canSeeAll && (
          <label className="flex items-center gap-2 text-sm text-neutral-800">
            <input type="checkbox" className="size-4 accent-brand-700" checked={!mine} onChange={(e) => url.set({ scope: e.target.checked ? 'all' : '' })} />
            Afficher tous les entretiens
          </label>
        )}
      </div>

      {list.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : list.error ? (
        <Alert title="Chargement impossible">{list.error.message}</Alert>
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            title={when === 'upcoming' ? 'Aucun entretien à venir' : 'Aucun entretien passé'}
            description={
              canSeeAll
                ? 'Planifiez un entretien depuis une candidature (bouton « Planifier un entretien »).'
                : 'Les entretiens auxquels l’équipe recrutement vous associe apparaîtront ici.'
            }
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {[...groups.entries()].map(([day, list]) => (
            <section key={day} aria-label={day}>
              <h2 className="mb-2 text-sm font-semibold capitalize text-neutral-700">{day}</h2>
              <Card className="p-0">
                <ul className="divide-y divide-neutral-100">
                  {list.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-4 px-5 py-3">
                      <p className="tabular w-28 shrink-0 text-sm font-medium text-neutral-900">
                        {time(i.startAt)}–{time(i.endAt)}
                      </p>
                      <div className="min-w-0 flex-1">
                        <Link href={`/app/interviews/${i.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                          {i.candidate.name}
                        </Link>
                        <p className="text-sm text-neutral-600">
                          {INTERVIEW_KIND_LABELS[i.kind]} · {i.job.title}
                          {i.timezone !== tz ? ` · fuseau ${i.timezone}` : ''}
                        </p>
                      </div>
                      <p className="hidden text-sm text-neutral-600 md:block">{i.participants.map((p) => p.name).join(', ')}</p>
                      <InterviewStatusBadge interview={i} />
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          ))}
          {list.hasNextPage && (
            <div className="text-center">
              <Button variant="ghost" size="sm" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
                Afficher plus
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
