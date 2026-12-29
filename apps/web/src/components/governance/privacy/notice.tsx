'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, Skeleton } from '@/components/ui/feedback';
import { TextAreaField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { govKeys, useNotice } from '@/lib/governance';

/** Notice d'information (US-11.1) : chaque publication crée une version, les précédentes restent tracées. */
export function NoticeTab({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const notice = useNotice();
  const [draft, setDraft] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[] | undefined>();
  const publish = useMutation({
    mutationFn: (body: string) => api('POST', '/v1/privacy/notice', { body }),
    onSuccess: () => {
      setDraft(null);
      setErrors(undefined);
      void queryClient.invalidateQueries({ queryKey: govKeys.privacy });
    },
    onError: (err) => setErrors(err instanceof ApiError ? (err.fields.body ?? [err.message]) : ['Une erreur inattendue est survenue.']),
  });

  if (notice.isPending) return <Skeleton className="h-64 w-full" />;
  if (notice.error) return <Alert>{notice.error.message}</Alert>;
  const n = notice.data;

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_18rem]">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-neutral-950">
            Notice en vigueur <Badge tone={n.isDefault ? 'neutral' : 'brand'}>{n.isDefault ? 'Notice par défaut' : `Version ${n.version}`}</Badge>
          </h2>
          {canManage && draft === null && (
            <Button variant="secondary" size="sm" onClick={() => setDraft(n.body)}>
              Rédiger une nouvelle version
            </Button>
          )}
        </div>
        <p className="mt-1 text-sm text-neutral-700">Affichée sur la page carrière avant chaque dépôt et envoyée aux candidats collectés indirectement.</p>
        {draft === null ? (
          <div className="mt-4 whitespace-pre-line rounded-md bg-neutral-50 p-4 text-sm leading-6 text-neutral-900">{n.body}</div>
        ) : (
          <form
            className="mt-4 flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              publish.mutate(draft);
            }}
          >
            <TextAreaField label="Texte de la notice" name="body" rows={16} value={draft} onChange={(e) => setDraft(e.target.value)} errors={errors} hint="Finalités, destinataires, durées de conservation, droits et contact. 200 caractères minimum." />
            <Alert tone="info">La publication s’applique immédiatement aux nouvelles candidatures ; les candidatures déjà reçues gardent la référence de la version présentée.</Alert>
            <div className="flex gap-3">
              <Button type="submit" loading={publish.isPending}>
                Publier la version {n.version + 1}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setDraft(null)}>
                Annuler
              </Button>
            </div>
          </form>
        )}
      </Card>
      <Card>
        <h2 className="text-md font-semibold text-neutral-950">Historique</h2>
        {n.history.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-700">Aucune version publiée : la notice par défaut s’applique.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2 text-sm">
            {n.history.map((h) => (
              <li key={h.version}>
                <span className="font-medium text-neutral-950">Version {h.version}</span>
                <span className="block text-neutral-600">
                  {formatDate(h.publishedAt)}
                  {h.publishedBy ? ` · ${h.publishedBy}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
