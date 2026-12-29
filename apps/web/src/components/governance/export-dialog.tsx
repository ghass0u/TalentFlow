'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { APPLICATION_STATUS_LABELS, APPLICATION_STATUSES, EXPORT_STATUS_LABELS, EXPORT_TTL_MINUTES, type ExportDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { govKeys, useExports } from '@/lib/governance';

/**
 * Export CSV des candidatures (US-09.2). Les coordonnées ne sont incluses que
 * sur demande explicite ; le lien n'est valable que pour son demandeur, 1 h.
 */
export function ExportDialog({
  open,
  onClose,
  defaults,
  jobs,
}: {
  open: boolean;
  onClose: () => void;
  defaults: { from: string; to: string; jobId?: string };
  jobs: { id: string; title: string }[];
}) {
  const queryClient = useQueryClient();
  const exportsList = useExports(open);
  const [from, setFrom] = useState(defaults.from);
  const [to, setTo] = useState(defaults.to);
  const [jobId, setJobId] = useState(defaults.jobId ?? '');
  const [status, setStatus] = useState('');
  const [includeContact, setIncludeContact] = useState(false);
  const [error, setError] = useState<{ message: string; fields: Record<string, string[]> } | null>(null);
  const [result, setResult] = useState<ExportDto | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<ExportDto>('POST', '/v1/exports', {
        from: from || undefined,
        to: to || undefined,
        jobId: jobId || undefined,
        status: status || undefined,
        includeContact,
      }),
    onSuccess: (data) => {
      setResult(data);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: govKeys.exports });
    },
    onError: (err) => setError(err instanceof ApiError ? { message: err.message, fields: err.fields } : { message: 'Une erreur inattendue est survenue.', fields: {} }),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Exporter les candidatures" description="Fichier CSV (séparateur « ; », compatible Excel). Les candidatures archivées n’y figurent pas." wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        {error && <Alert>{error.message}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Candidatures reçues à partir du" name="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} errors={error?.fields.from} />
          <TextField label="Jusqu’au" name="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} errors={error?.fields.to} />
          <SelectField label="Offre" name="jobId" value={jobId} onChange={(e) => setJobId(e.target.value)} options={[{ value: '', label: 'Toutes les offres' }, ...jobs.map((j) => ({ value: j.id, label: j.title }))]} />
          <SelectField
            label="Statut"
            name="status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[{ value: '', label: 'Tous les statuts' }, ...APPLICATION_STATUSES.map((s) => ({ value: s, label: APPLICATION_STATUS_LABELS[s] }))]}
          />
        </div>
        <label className="flex items-start gap-3 rounded-md border border-neutral-200 p-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" checked={includeContact} onChange={(e) => setIncludeContact(e.target.checked)} />
          <span>
            <span className="font-medium text-neutral-950">Inclure les coordonnées (email, téléphone)</span>
            <span className="block text-neutral-700">À réserver aux usages qui le nécessitent : l’export est tracé dans le journal d’audit.</span>
          </span>
        </label>
        {result && (
          <Alert tone={result.status === 'ready' ? 'success' : 'info'}>
            {result.status === 'ready' ? (
              <>
                {result.rowCount} candidature(s) exportée(s).{' '}
                <a className="font-semibold underline" href={result.downloadUrl!}>
                  Télécharger le fichier
                </a>{' '}
                (lien valable {EXPORT_TTL_MINUTES} minutes).
              </>
            ) : (
              'Volume important : l’export est en préparation. Vous recevrez une notification dès qu’il sera prêt.'
            )}
          </Alert>
        )}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Fermer
          </Button>
          <Button type="submit" loading={create.isPending}>
            Générer l’export
          </Button>
        </div>
      </form>
      {exportsList.data && exportsList.data.length > 0 && (
        <section className="mt-6 border-t border-neutral-200 pt-4">
          <h3 className="text-sm font-semibold text-neutral-950">Mes exports récents</h3>
          <ul className="mt-2 divide-y divide-neutral-100 text-sm">
            {exportsList.data.slice(0, 5).map((x) => (
              <li key={x.id} className="flex items-center justify-between gap-3 py-2">
                <span className="text-neutral-700">
                  {formatDateTime(x.createdAt)} · {x.rowCount ?? '—'} ligne(s){x.includeContact ? ' · avec coordonnées' : ''}
                </span>
                {x.downloadUrl ? (
                  <a className="font-medium text-brand-700 hover:underline" href={x.downloadUrl}>
                    Télécharger
                  </a>
                ) : (
                  <Badge tone={x.status === 'pending' ? 'info' : 'neutral'}>{EXPORT_STATUS_LABELS[x.status]}</Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Dialog>
  );
}
