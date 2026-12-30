'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { COMMUNICATION_STATUS_LABELS, type ApplicationEventDto, type Page } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge, EmptyState, Skeleton } from '@/components/ui/feedback';
import { api, qs } from '@/lib/api';
import { collabKeys } from '@/lib/collaboration';
import { formatDateTime, formatRelative } from '@/lib/format';
import { CommentItem } from './comments';

const DOT: Record<string, string> = {
  comment: 'bg-neutral-500',
  interview: 'bg-brand-700',
  scorecard: 'bg-success-700',
  email: 'bg-info-700',
  stage: 'bg-warning-800',
  application: 'bg-brand-600',
};

function EmailEvent({ event }: { event: ApplicationEventDto }) {
  const [open, setOpen] = useState(false);
  const c = event.communication!;
  return (
    <div className="rounded-md border border-neutral-200 bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-neutral-950">{c.subject}</span>
        <Badge tone={c.status === 'sent' || c.status === 'delivered' ? 'success' : c.status === 'failed' || c.status === 'bounced' ? 'danger' : 'neutral'}>{COMMUNICATION_STATUS_LABELS[c.status]}</Badge>
      </div>
      {c.recipient && <p className="text-xs text-neutral-600">À : {c.recipient}</p>}
      {c.status === 'failed' && <p className="mt-1 text-sm text-danger-700">Le fournisseur n’a pas pu délivrer ce message. Vérifiez l’adresse puis renvoyez-le.</p>}
      {c.status === 'bounced' && (
        <p className="mt-1 text-sm text-danger-700">Le serveur du destinataire a refusé le message. Vérifiez l’adresse avant de renvoyer.</p>
      )}
      {c.status === 'queued' && <p className="mt-1 text-xs text-neutral-600">Envoi en cours, nouvel essai automatique en cas d’échec temporaire.</p>}
      <button type="button" className="mt-1 text-xs font-medium text-brand-700 hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Masquer le message' : 'Afficher le message'}
      </button>
      {open && <p className="mt-2 whitespace-pre-line border-t border-neutral-100 pt-2 text-sm text-neutral-800">{c.body}</p>}
    </div>
  );
}

/** Timeline d'une candidature (US-08.2), paginée, filtrée côté serveur selon le rôle. */
export function ApplicationTimeline({ applicationId }: { applicationId: string }) {
  const timeline = useInfiniteQuery({
    queryKey: collabKeys.timeline(applicationId),
    queryFn: ({ pageParam }) => api<Page<ApplicationEventDto>>('GET', `/v1/applications/${applicationId}/timeline${qs({ cursor: pageParam, limit: 30 })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) => p.items.some((e) => e.type === 'email.queued')) ? 3000 : false,
  });

  if (timeline.isPending) return <Skeleton className="h-48 w-full" />;
  if (timeline.error) return <Alert title="Historique indisponible">{timeline.error.message}</Alert>;
  const events = timeline.data.pages.flatMap((p) => p.items);
  if (events.length === 0) return <EmptyState title="Aucun évènement" description="Les échanges et décisions apparaîtront ici." />;

  return (
    <>
      <ol className="relative flex flex-col gap-5 border-l border-neutral-200 pl-6" aria-label="Historique de la candidature">
        {events.map((e) => (
          <li key={e.id} className="relative">
            <span aria-hidden className={`absolute -left-[29px] top-1.5 size-2.5 rounded-full border-2 border-surface ${DOT[e.type.split('.')[0]!] ?? 'bg-neutral-500'}`} />
            <p className="text-xs text-neutral-600">
              <time dateTime={e.at} title={formatDateTime(e.at)}>
                {formatRelative(e.at)}
              </time>
              {e.actor ? ` · ${e.actor.name}` : ''}
            </p>
            {e.comment ? (
              <div className="mt-1">
                <CommentItem comment={e.comment} applicationId={applicationId} />
              </div>
            ) : e.communication ? (
              <div className="mt-1">
                <EmailEvent event={e} />
              </div>
            ) : (
              <>
                <p className={`text-sm ${e.type === 'comment.deleted' ? 'italic text-neutral-600' : 'text-neutral-950'}`}>
                  {e.interviewId ? (
                    <Link href={`/app/interviews/${e.interviewId}`} className="hover:text-brand-700 hover:underline">
                      {e.summary}
                    </Link>
                  ) : (
                    e.summary
                  )}
                </p>
                {e.detail && <p className="text-sm text-neutral-700">{e.detail}</p>}
              </>
            )}
          </li>
        ))}
      </ol>
      {timeline.hasNextPage && (
        <div className="mt-4 text-center">
          <Button variant="ghost" size="sm" loading={timeline.isFetchingNextPage} onClick={() => timeline.fetchNextPage()}>
            Afficher les évènements plus anciens
          </Button>
        </div>
      )}
    </>
  );
}
