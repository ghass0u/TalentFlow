'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { AUDIT_ACTION_LABELS, type AuditEventDto } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { api, qs } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

const ACTION_OPTIONS = [{ value: '', label: 'Toutes les actions' }, ...Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'fr'))];

/** Détails non sensibles de l'événement (l'audit ne contient ni email, ni CV, ni note). */
function metadataSummary(meta: Record<string, unknown>) {
  const entries = Object.entries(meta).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object');
  if (!entries.length) return null;
  return entries
    .slice(0, 4)
    .map(([k, v]) => `${k} : ${String(v)}`)
    .join(' · ');
}

/** Journal d'audit (US-11.x, PRD §5.3) : lecture seule, filtrable, paginé. */
export default function AuditPage() {
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const filters = { action, from, to };
  const query = useInfiniteQuery({
    queryKey: ['audit', filters],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<{ items: AuditEventDto[]; nextCursor: string | null }>('GET', `/v1/audit-events${qs({ ...filters, cursor: pageParam || undefined })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader title="Journal d’audit" description="Actions sensibles réalisées dans l’espace : accès, exports, modifications de droits, traitements RGPD. Le journal ne peut être ni modifié ni supprimé." />
      <div className="mb-6 flex flex-wrap items-end gap-4" role="search" aria-label="Filtres du journal">
        <div className="w-72">
          <SelectField label="Action" name="action" value={action} onChange={(e) => setAction(e.target.value)} options={ACTION_OPTIONS} />
        </div>
        <TextField label="Du" name="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <TextField label="Au" name="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <Card className="p-0">
        {query.isPending ? (
          <div className="p-6">
            <Skeleton className="h-48 w-full" />
          </div>
        ) : query.error ? (
          <div className="p-6">
            <Alert>{query.error.message}</Alert>
          </div>
        ) : items.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Aucun événement" description="Aucune action ne correspond à ces filtres." />
          </div>
        ) : (
          <table className="w-full text-sm">
            <caption className="sr-only">Événements du journal d’audit</caption>
            <thead>
              <tr className="border-b border-neutral-200 text-left text-neutral-600">
                <th scope="col" className="px-6 py-3 font-medium">
                  Date
                </th>
                <th scope="col" className="px-3 py-3 font-medium">
                  Action
                </th>
                <th scope="col" className="px-3 py-3 font-medium">
                  Auteur
                </th>
                <th scope="col" className="px-6 py-3 font-medium">
                  Détails
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={e.id} className="border-b border-neutral-100 align-top last:border-0">
                  <td className="whitespace-nowrap px-6 py-3 tabular-nums text-neutral-700">{formatDateTime(e.createdAt)}</td>
                  <td className="px-3 py-3 font-medium text-neutral-950">{e.label}</td>
                  <td className="px-3 py-3 text-neutral-900">{e.actor?.name ?? 'Système'}</td>
                  <td className="px-6 py-3 text-neutral-700">
                    <span className="text-neutral-600">{e.resourceType}</span>
                    {metadataSummary(e.metadata) && <span className="block break-all text-xs">{metadataSummary(e.metadata)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {query.hasNextPage && (
        <div className="mt-4">
          <Button variant="secondary" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            Charger plus
          </Button>
        </div>
      )}
    </>
  );
}
