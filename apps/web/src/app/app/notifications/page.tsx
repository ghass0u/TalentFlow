'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import Link from 'next/link';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { govKeys, useNotifications } from '@/lib/governance';

/** Notifications in-app : rappels, automatisations, exports prêts, échéances RGPD. */
export default function NotificationsPage() {
  const queryClient = useQueryClient();
  const list = useNotifications();
  const refresh = () => queryClient.invalidateQueries({ queryKey: govKeys.notifications });
  const readAll = useMutation({ mutationFn: () => api('POST', '/v1/notifications/read-all'), onSettled: refresh });
  const read = useMutation({ mutationFn: (id: string) => api('POST', `/v1/notifications/${id}/read`), onSettled: refresh });

  return (
    <>
      <PageHeader
        title="Notifications"
        description="Rappels et informations qui vous concernent."
        action={
          list.data && list.data.unread > 0 ? (
            <Button variant="secondary" loading={readAll.isPending} onClick={() => readAll.mutate()}>
              Tout marquer comme lu
            </Button>
          ) : undefined
        }
      />
      <Card className="max-w-3xl p-0">
        {list.isPending ? (
          <div className="p-6">
            <Skeleton className="h-40 w-full" />
          </div>
        ) : list.error ? (
          <div className="p-6">
            <Alert>{list.error.message}</Alert>
          </div>
        ) : list.data.items.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Aucune notification" description="Vous serez prévenu·e ici des évaluations attendues et des événements de vos recrutements." />
          </div>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {list.data.items.map((n) => (
              <li key={n.id} className={clsx('flex items-start gap-3 px-6 py-4', !n.readAt && 'bg-brand-50')}>
                <span aria-hidden className={clsx('mt-2 size-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-brand-700')} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-neutral-950">
                    {n.link ? (
                      <Link href={n.link} className="hover:underline" onClick={() => !n.readAt && read.mutate(n.id)}>
                        {n.title}
                      </Link>
                    ) : (
                      n.title
                    )}
                    {!n.readAt && <span className="sr-only"> (non lue)</span>}
                  </p>
                  {n.body && <p className="text-sm text-neutral-700">{n.body}</p>}
                  <p className="mt-1 text-xs text-neutral-600">{formatRelative(n.createdAt)}</p>
                </div>
                {!n.readAt && (
                  <Button size="sm" variant="ghost" onClick={() => read.mutate(n.id)}>
                    Marquer comme lue
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
