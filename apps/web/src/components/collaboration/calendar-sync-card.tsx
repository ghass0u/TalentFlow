'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { PROVIDER_INFO, SYNC_STATUS_LABELS, type InterviewCalendarSyncDto, type SyncStatus } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, Skeleton } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { integrationKeys, useInterviewCalendarSync } from '@/lib/integrations';

const TONE: Record<SyncStatus, 'success' | 'neutral' | 'warning' | 'danger'> = {
  synced: 'success',
  pending: 'neutral',
  retrying: 'neutral',
  failed: 'warning',
  revoked: 'neutral',
  removed: 'neutral',
};

/** État de l'entretien dans l'agenda de chaque participant (US-07.2). L'ATS reste la référence. */
export function CalendarSyncCard({ interviewId, meId }: { interviewId: string; meId: string | undefined }) {
  const qc = useQueryClient();
  const sync = useInterviewCalendarSync(interviewId);
  const [error, setError] = useState<string | null>(null);
  const resync = useMutation({
    mutationFn: () => api<InterviewCalendarSyncDto[]>('POST', `/v1/interviews/${interviewId}/calendar-sync/resync`),
    onSuccess: (data) => {
      setError(null);
      qc.setQueryData(integrationKeys.interviewSync(interviewId), data);
      qc.invalidateQueries({ queryKey: integrationKeys.calendar });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur inattendue'),
  });
  if (sync.isPending) return <Skeleton className="h-28 w-full" />;
  if (sync.error) return null;
  const mine = sync.data.find((s) => s.userId === meId);

  return (
    <Card>
      <h2 className="mb-3 text-heading-sm font-semibold">Agendas</h2>
      <ul className="flex flex-col gap-3 text-sm">
        {sync.data.map((s) => (
          <li key={s.userId} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-neutral-950">{s.name}</span>
              {s.status ? <Badge tone={TONE[s.status]}>{SYNC_STATUS_LABELS[s.status]}</Badge> : <Badge>Invitation .ics</Badge>}
            </div>
            <span className="text-xs text-neutral-600">
              {s.provider ? PROVIDER_INFO[s.provider].label : 'Pas d’agenda connecté'}
              {s.syncedAt && s.status === 'synced' ? ` · ${formatRelative(s.syncedAt)}` : ''}
            </span>
            {s.error && s.status !== 'synced' && <span className="text-xs text-neutral-800">{s.error.message}</span>}
          </li>
        ))}
      </ul>
      {mine && (mine.status === 'failed' || mine.status === 'retrying') && (
        <div className="mt-3 flex flex-col gap-2">
          {mine.canResync ? (
            <Button size="sm" variant="secondary" onClick={() => resync.mutate()} loading={resync.isPending}>
              Resynchroniser mon agenda
            </Button>
          ) : (
            <Link href="/app/settings/integrations" className="text-sm font-medium text-brand-700 hover:underline">
              Reconnecter mon agenda
            </Link>
          )}
        </div>
      )}
      {mine && !mine.provider && (
        <Link href="/app/settings/integrations" className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">
          Connecter mon agenda
        </Link>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
