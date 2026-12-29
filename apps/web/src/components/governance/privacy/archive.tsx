'use client';

import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { APPLICATION_STATUS_LABELS, REJECTION_REASONS, WITHDRAWAL_REASONS, type ApplicationStatus, type ArchivedCandidateDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { useArchiveSearch } from '@/lib/governance';

const REASONS: Record<string, string> = { ...REJECTION_REASONS, ...WITHDRAWAL_REASONS };

/** Archive probatoire : recherche par nom, consultation motivée et tracée. */
export function ArchiveTab() {
  const [q, setQ] = useState('');
  const debounced = useDebounced(q);
  const results = useArchiveSearch(debounced);
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [opened, setOpened] = useState<ArchivedCandidateDto | null>(null);
  const open = useMutation({
    mutationFn: () => api<ArchivedCandidateDto>('POST', `/v1/privacy/archive/${target!.id}/open`, { reason }),
    onSuccess: (data) => {
      setOpened(data);
      setTarget(null);
      setReason('');
    },
  });
  const reasonErrors = open.error instanceof ApiError ? open.error.fields.reason : undefined;

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Card>
        <h2 className="text-lg font-semibold text-neutral-950">Archive probatoire</h2>
        <p className="mt-1 text-sm text-neutral-700">
          Dossiers sortis de la base active, conservés pour pouvoir justifier une décision en cas de contestation. Chaque consultation exige un motif et est inscrite au journal d’audit.
        </p>
        <div className="mt-4 max-w-sm">
          <TextField label="Rechercher" name="q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom ou email" />
        </div>
        {results.isPending ? (
          <Skeleton className="mt-4 h-20 w-full" />
        ) : results.error ? (
          <div className="mt-4">
            <Alert>{results.error.message}</Alert>
          </div>
        ) : results.data.length === 0 ? (
          <div className="mt-4">
            <EmptyState title="Aucun dossier archivé" description={debounced ? 'Aucun résultat pour cette recherche.' : 'Les dossiers non retenus sont archivés automatiquement après le délai prévu.'} />
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-neutral-100 text-sm">
            {results.data.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-medium text-neutral-950">{c.name}</span>
                  <span className="text-neutral-600"> · archivé le {formatDate(c.archivedAt)}</span>
                </span>
                <Button size="sm" variant="secondary" onClick={() => setTarget(c)}>
                  Consulter…
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {opened && (
        <Card>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-neutral-950">{opened.name}</h2>
              <p className="text-sm text-neutral-700">
                Archivé le {formatDate(opened.archivedAt)} · conservation jusqu’au {formatDate(opened.retainUntil)}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setOpened(null)}>
              Fermer
            </Button>
          </div>
          <ul className="mt-4 divide-y divide-neutral-100 text-sm">
            {opened.applications.map((a, i) => (
              <li key={i} className="py-2">
                <span className="font-medium text-neutral-950">{a.jobTitle}</span>
                <span className="text-neutral-700">
                  {' '}
                  · {APPLICATION_STATUS_LABELS[a.status as ApplicationStatus] ?? a.status}
                  {a.outcomeReason ? ` (${REASONS[a.outcomeReason] ?? a.outcomeReason})` : ''} · clôturée le {formatDate(a.closedAt)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {target && (
        <Dialog open onOpenChange={(o) => !o && setTarget(null)} title={`Consulter le dossier de ${target.name}`} description="Indiquez pourquoi vous avez besoin d’accéder à ce dossier archivé. Le motif est conservé dans le journal d’audit.">
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              open.mutate();
            }}
          >
            {open.error && !reasonErrors && <Alert>{open.error.message}</Alert>}
            <TextAreaField label="Motif de consultation" name="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} errors={reasonErrors} hint="Par exemple : réponse à une réclamation, contrôle de l’inspection du travail." required />
            <div className="flex justify-end gap-3">
              <Button type="button" variant="secondary" onClick={() => setTarget(null)}>
                Annuler
              </Button>
              <Button type="submit" loading={open.isPending}>
                Consulter
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
