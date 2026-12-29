'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { CandidateSummaryDto, Page } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Avatar } from '@/components/recruiting/status';
import { Button, buttonStyles } from '@/components/ui/button';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { ActiveFilters, MultiSelect } from '@/components/ui/multi-select';
import { api, qs } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { useDebounced, useUrlFilters } from '@/lib/hooks';
import { keys, useJobs, useSources, useTags } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

/** Recherche candidats (US-04.1) : texte sans accents, filtres AND entre familles, OR au sein d'une famille. */
export default function CandidatesPage() {
  const { data: me } = useMe();
  const url = useUrlFilters(['q', 'jobIds', 'sourceIds', 'tagIds'] as const);
  const [search, setSearch] = useState(url.values.q);
  const q = useDebounced(search);
  const jobs = useJobs();
  const sources = useSources();
  const tags = useTags();
  const canWrite = hasPermission(me, 'candidates.write');

  const urlQ = url.values.q;
  const setUrl = url.set;
  useEffect(() => {
    if (q !== urlQ) setUrl({ q });
  }, [q, urlQ, setUrl]);

  const filters = { q, jobIds: url.lists.jobIds, sourceIds: url.lists.sourceIds, tagIds: url.lists.tagIds };
  const results = useInfiniteQuery({
    queryKey: [...keys.candidates, 'search', filters],
    queryFn: ({ pageParam }) => api<Page<CandidateSummaryDto>>('GET', `/v1/candidates${qs({ ...filters, cursor: pageParam, limit: 25 })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: (prev) => prev,
  });
  const items = results.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Boolean(q || url.activeCount);
  const label = (list: { id: string; label?: string; name?: string; title?: string }[] | undefined, id: string) => {
    const found = list?.find((x) => x.id === id);
    return found?.label ?? found?.name ?? found?.title ?? '…';
  };

  return (
    <>
      <PageHeader
        title="Candidats"
        description="Recherchez dans tous les profils auxquels vous avez accès."
        action={
          canWrite ? (
            <Link href="/app/candidates/new" className={buttonStyles()}>
              Ajouter un candidat
            </Link>
          ) : undefined
        }
      />

      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="candidate-search" className="sr-only">
            Rechercher par nom, email, intitulé ou ville
          </label>
          <input
            id="candidate-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Nom, email, intitulé, ville…"
            className="h-10 w-80 rounded-md border border-neutral-300 bg-surface px-3 text-sm placeholder:text-neutral-500 focus:border-brand-600 focus:outline-none"
          />
          <MultiSelect
            label="Offre"
            options={(jobs.data ?? []).map((j) => ({ value: j.id, label: j.title }))}
            selected={url.lists.jobIds}
            onChange={(v) => url.set({ jobIds: v })}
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
        </div>
        <ActiveFilters
          chips={[
            ...(q ? [{ key: 'q', label: `« ${q} »`, onRemove: () => setSearch('') }] : []),
            ...url.lists.jobIds.map((id) => ({ key: `j${id}`, label: label(jobs.data, id), onRemove: () => url.set({ jobIds: url.lists.jobIds.filter((v) => v !== id) }) })),
            ...url.lists.sourceIds.map((id) => ({ key: `s${id}`, label: label(sources.data, id), onRemove: () => url.set({ sourceIds: url.lists.sourceIds.filter((v) => v !== id) }) })),
            ...url.lists.tagIds.map((id) => ({ key: `t${id}`, label: label(tags.data, id), onRemove: () => url.set({ tagIds: url.lists.tagIds.filter((v) => v !== id) }) })),
          ]}
          onReset={() => {
            setSearch('');
            url.reset();
          }}
        />
      </div>

      <Card className="p-0">
        {results.isPending ? (
          <div className="flex flex-col gap-3 p-6">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : results.error ? (
          <div className="p-6">
            <Alert title="Recherche impossible">{results.error.message}</Alert>
          </div>
        ) : items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={filtered ? 'Aucun candidat ne correspond' : 'Aucun candidat pour le moment'}
              description={
                filtered
                  ? 'Essayez un autre mot-clé ou retirez un filtre.'
                  : 'Les candidatures reçues via la page carrière apparaîtront ici. Vous pouvez aussi ajouter un profil manuellement.'
              }
              action={
                filtered ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSearch('');
                      url.reset();
                    }}
                  >
                    Réinitialiser les filtres
                  </Button>
                ) : canWrite ? (
                  <Link href="/app/candidates/new" className={buttonStyles()}>
                    Ajouter un candidat
                  </Link>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Résultats de recherche</caption>
              <thead className="border-b border-neutral-200 text-neutral-700">
                <tr>
                  <th scope="col" className="px-6 py-3 font-medium">Candidat</th>
                  <th scope="col" className="px-4 py-3 font-medium">Ville</th>
                  <th scope="col" className="px-4 py-3 font-medium">Étiquettes</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Candidatures</th>
                  <th scope="col" className="px-6 py-3 font-medium">Dernière activité</th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => {
                  const name = `${c.firstName} ${c.lastName}`;
                  return (
                    <tr key={c.id} className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50">
                      <td className="px-6 py-3">
                        <div className="flex items-center gap-3">
                          <Avatar name={name} size="sm" />
                          <div>
                            <Link href={`/app/candidates/${c.id}`} className="font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                              {name}
                            </Link>
                            <p className="text-neutral-600">{[c.headline, c.email].filter(Boolean).join(' · ')}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-neutral-700">{c.city ?? '—'}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {c.tags.map((t) => (
                            <Badge key={t.id}>{t.label}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="tabular px-4 py-3 text-right">{c.applicationsCount}</td>
                      <td className="px-6 py-3 text-neutral-700">{formatRelative(c.lastActivityAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {results.hasNextPage && (
              <div className="border-t border-neutral-200 p-3 text-center">
                <Button variant="ghost" size="sm" loading={results.isFetchingNextPage} onClick={() => results.fetchNextPage()}>
                  Afficher plus
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
