'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  PRIVACY_REQUEST_STATUS_LABELS,
  PRIVACY_REQUEST_TYPE_LABELS,
  PRIVACY_REQUEST_TYPES,
  type CandidateSummaryDto,
  type PrivacyRequestDto,
  type PrivacyRequestType,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError, qs } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { govKeys, usePrivacyRequests } from '@/lib/governance';

const STATUS_TONES = { received: 'warning', verified: 'info', completed: 'success', rejected: 'neutral' } as const;
const EVENT_LABELS: Record<string, string> = {
  received: 'Demande reçue',
  verified: 'Identité vérifiée',
  rejected: 'Demande refusée',
  processors_notified: 'Sous-traitants informés',
  'completed:anonymize': 'Données anonymisées',
  'completed:exception': 'Conservation avec exception documentée',
  'completed:done': 'Demande traitée',
};

type Err = { message: string; fields: Record<string, string[]> } | null;
const toErr = (err: unknown): Err => (err instanceof ApiError ? { message: err.message, fields: err.fields } : { message: 'Une erreur inattendue est survenue.', fields: {} });

/** Sélection d'un candidat de la base active, par nom ou email. */
function CandidatePicker({ value, onChange }: { value: { id: string; name: string } | null; onChange: (c: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState('');
  const debounced = useDebounced(q);
  const results = useQuery({
    queryKey: ['candidates', 'picker', debounced],
    queryFn: () => api<{ items: CandidateSummaryDto[] }>('GET', `/v1/candidates${qs({ q: debounced, limit: 5 })}`),
    enabled: debounced.length >= 2,
  });
  if (value) {
    return (
      <div className="flex items-center justify-between rounded-md border border-neutral-200 px-3 py-2 text-sm">
        <span>
          Candidat : <span className="font-medium text-neutral-950">{value.name}</span>
        </span>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>
          Changer
        </Button>
      </div>
    );
  }
  return (
    <div>
      <TextField label="Candidat concerné (facultatif)" name="candidateSearch" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom ou email" hint="Vous pourrez aussi le rattacher lors de la vérification." />
      {results.data && results.data.items.length > 0 && (
        <ul className="mt-1 rounded-md border border-neutral-200 text-sm">
          {results.data.items.map((c) => (
            <li key={c.id}>
              <button type="button" className="w-full px-3 py-2 text-left hover:bg-neutral-50" onClick={() => onChange({ id: c.id, name: `${c.firstName} ${c.lastName}` })}>
                {c.firstName} {c.lastName}
                {c.email ? <span className="text-neutral-600"> · {c.email}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NewRequestDialog({ onClose, candidate }: { onClose: () => void; candidate?: { id: string; name: string; email?: string | null } }) {
  const queryClient = useQueryClient();
  const [type, setType] = useState<PrivacyRequestType>('access');
  const [linked, setLinked] = useState<{ id: string; name: string } | null>(candidate ?? null);
  const [name, setName] = useState(candidate?.name ?? '');
  const [email, setEmail] = useState(candidate?.email ?? '');
  const [receivedAt, setReceivedAt] = useState(new Intl.DateTimeFormat('en-CA').format(new Date()));
  const [details, setDetails] = useState('');
  const [error, setError] = useState<Err>(null);
  const create = useMutation({
    mutationFn: () => api('POST', '/v1/privacy/requests', { type, candidateId: linked?.id ?? null, requesterName: name, requesterEmail: email, receivedAt, details: details || undefined }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: govKeys.privacy });
      onClose();
    },
    onError: (err) => setError(toErr(err)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Enregistrer une demande de droits" description="Le délai de réponse court à partir de la date de réception." wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        {error && <Alert>{error.message}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Type de demande" name="type" value={type} onChange={(e) => setType(e.target.value as PrivacyRequestType)} options={PRIVACY_REQUEST_TYPES.map((t) => ({ value: t, label: PRIVACY_REQUEST_TYPE_LABELS[t] }))} />
          <TextField label="Reçue le" name="receivedAt" type="date" value={receivedAt} onChange={(e) => setReceivedAt(e.target.value)} errors={error?.fields.receivedAt} />
          <TextField label="Nom du demandeur" name="requesterName" value={name} onChange={(e) => setName(e.target.value)} required errors={error?.fields.requesterName} />
          <TextField label="Email du demandeur" name="requesterEmail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required errors={error?.fields.requesterEmail} />
        </div>
        {!candidate && <CandidatePicker value={linked} onChange={setLinked} />}
        <TextAreaField label="Contenu de la demande (facultatif)" name="details" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={create.isPending}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const OUTCOMES: Record<PrivacyRequestType, { value: string; label: string }[]> = {
  erasure: [
    { value: 'anonymize', label: 'Anonymiser le candidat' },
    { value: 'exception', label: 'Conserver : exception documentée (archive probatoire, litige)' },
  ],
  access: [{ value: 'done', label: 'Générer l’export des données' }],
  rectification: [{ value: 'done', label: 'Données rectifiées' }],
  restriction: [{ value: 'done', label: 'Limiter le traitement (plus d’emails ni d’automatisations)' }],
  opposition: [{ value: 'done', label: 'Retirer du vivier' }],
};

function RequestDialog({ request, canManage, onClose }: { request: PrivacyRequestDto; canManage: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [method, setMethod] = useState('');
  const [linked, setLinked] = useState<{ id: string; name: string } | null>(request.candidate);
  const [outcome, setOutcome] = useState(OUTCOMES[request.type][0]!.value);
  const [resolution, setResolution] = useState('');
  const [processorsNotified, setProcessorsNotified] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState<Err>(null);
  const [current, setCurrent] = useState(request);
  const done = (data: PrivacyRequestDto) => {
    setCurrent(data);
    setError(null);
    void queryClient.invalidateQueries({ queryKey: govKeys.privacy });
  };
  const verify = useMutation({ mutationFn: () => api<PrivacyRequestDto>('POST', `/v1/privacy/requests/${current.id}/verify`, { method, candidateId: linked?.id ?? null }), onSuccess: done, onError: (e) => setError(toErr(e)) });
  const complete = useMutation({ mutationFn: () => api<PrivacyRequestDto>('POST', `/v1/privacy/requests/${current.id}/complete`, { outcome, resolution, processorsNotified }), onSuccess: done, onError: (e) => setError(toErr(e)) });
  const reject = useMutation({ mutationFn: () => api<PrivacyRequestDto>('POST', `/v1/privacy/requests/${current.id}/reject`, { reason: rejectReason }), onSuccess: done, onError: (e) => setError(toErr(e)) });
  const open = current.status === 'received' || current.status === 'verified';

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${PRIVACY_REQUEST_TYPE_LABELS[current.type]} — ${current.requesterName}`} description={`${current.requesterEmail} · reçue le ${formatDate(current.receivedAt)} · réponse attendue avant le ${formatDate(current.dueAt)}`} wide>
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={STATUS_TONES[current.status]}>{PRIVACY_REQUEST_STATUS_LABELS[current.status]}</Badge>
          {current.overdue && <Badge tone="danger">Délai dépassé</Badge>}
          {current.candidate && <span className="text-sm text-neutral-700">Candidat : {current.candidate.name}</span>}
        </div>
        {current.details && <p className="whitespace-pre-line rounded-md bg-neutral-50 p-3 text-sm text-neutral-900">{current.details}</p>}

        <section>
          <h3 className="text-sm font-semibold text-neutral-950">Suivi</h3>
          <ol className="mt-2 flex flex-col gap-2 border-l border-neutral-200 pl-4 text-sm">
            {current.events.map((e) => (
              <li key={e.id}>
                <span className="font-medium text-neutral-950">{EVENT_LABELS[e.type] ?? e.type}</span>
                <span className="text-neutral-600">
                  {' '}
                  · {formatDateTime(e.createdAt)}
                  {e.actor ? ` · ${e.actor.name}` : ''}
                </span>
                {e.note && <p className="text-neutral-700">{e.note}</p>}
              </li>
            ))}
          </ol>
        </section>

        {current.accessExportUrl && (
          <a className="text-sm font-semibold text-brand-700 hover:underline" href={current.accessExportUrl}>
            Télécharger l’export des données (JSON)
          </a>
        )}
        {error && <Alert>{error.message}</Alert>}

        {canManage && current.status === 'received' && !rejecting && (
          <form
            className="flex flex-col gap-4 rounded-md border border-neutral-200 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              verify.mutate();
            }}
          >
            <h3 className="text-sm font-semibold text-neutral-950">1. Vérifier l’identité du demandeur</h3>
            <TextField label="Vérification effectuée" name="method" value={method} onChange={(e) => setMethod(e.target.value)} placeholder="Ex. réponse depuis l’adresse connue du dossier" errors={error?.fields.method} required />
            <CandidatePicker value={linked} onChange={setLinked} />
            <div>
              <Button type="submit" loading={verify.isPending}>
                Identité vérifiée
              </Button>
            </div>
          </form>
        )}

        {canManage && current.status === 'verified' && !rejecting && (
          <form
            className="flex flex-col gap-4 rounded-md border border-neutral-200 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              complete.mutate();
            }}
          >
            <h3 className="text-sm font-semibold text-neutral-950">2. Traiter la demande</h3>
            <SelectField label="Traitement" name="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} options={OUTCOMES[current.type]} errors={error?.fields.outcome} />
            {outcome === 'anonymize' && <Alert tone="warning">L’anonymisation est définitive. Elle est refusée si un gel légal est posé sur le dossier.</Alert>}
            <TextAreaField label="Réponse apportée au demandeur" name="resolution" rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} errors={error?.fields.resolution} required />
            <label className="flex items-center gap-3 text-sm text-neutral-900">
              <input type="checkbox" className="size-4" checked={processorsNotified} onChange={(e) => setProcessorsNotified(e.target.checked)} />
              Les sous-traitants concernés ont été informés
            </label>
            <div>
              <Button type="submit" loading={complete.isPending}>
                Clôturer la demande
              </Button>
            </div>
          </form>
        )}

        {canManage && open && (
          rejecting ? (
            <form
              className="flex flex-col gap-4 rounded-md border border-neutral-200 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                reject.mutate();
              }}
            >
              <TextAreaField label="Motif du refus" name="reason" rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} hint="Ex. identité non vérifiable, demande manifestement infondée." required />
              <div className="flex gap-3">
                <Button type="submit" variant="danger" loading={reject.isPending}>
                  Refuser la demande
                </Button>
                <Button type="button" variant="secondary" onClick={() => setRejecting(false)}>
                  Annuler
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setRejecting(true)}>
                Refuser la demande…
              </Button>
            </div>
          )
        )}
        {!canManage && open && <p className="text-sm text-neutral-700">Le traitement est réservé à l’administrateur de l’espace.</p>}
      </div>
    </Dialog>
  );
}

/** Demandes d'exercice de droits (US-11.2). */
export function RequestsTab({ canManage }: { canManage: boolean }) {
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const list = usePrivacyRequests(status);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<PrivacyRequestDto | null>(null);

  return (
    <Card className="max-w-4xl p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-6">
        <div role="tablist" aria-label="Statut des demandes" className="flex gap-1 rounded-md bg-neutral-100 p-1">
          {(['open', 'closed'] as const).map((s) => (
            <button key={s} role="tab" aria-selected={status === s} className={`rounded px-3 py-1 text-sm font-medium ${status === s ? 'bg-surface text-neutral-950 shadow-sm' : 'text-neutral-700'}`} onClick={() => setStatus(s)}>
              {s === 'open' ? 'En cours' : 'Clôturées'}
            </button>
          ))}
        </div>
        <Button onClick={() => setCreating(true)}>Enregistrer une demande</Button>
      </div>
      {list.isPending ? (
        <div className="p-6">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : list.error ? (
        <div className="p-6">
          <Alert>{list.error.message}</Alert>
        </div>
      ) : list.data.length === 0 ? (
        <div className="p-6">
          <EmptyState title={status === 'open' ? 'Aucune demande en cours' : 'Aucune demande clôturée'} description="Les demandes d’accès, d’effacement ou d’opposition reçues par email ou courrier s’enregistrent ici." />
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-neutral-100">
          {list.data.map((r) => (
            <li key={r.id}>
              <button type="button" className="flex w-full flex-wrap items-center justify-between gap-3 px-6 py-4 text-left hover:bg-neutral-50" onClick={() => setSelected(r)}>
                <span>
                  <span className="font-medium text-neutral-950">
                    {PRIVACY_REQUEST_TYPE_LABELS[r.type]} — {r.requesterName}
                  </span>
                  <span className="block text-sm text-neutral-700">
                    Reçue le {formatDate(r.receivedAt)} · {r.status === 'completed' || r.status === 'rejected' ? 'clôturée' : `réponse avant le ${formatDate(r.dueAt)}`}
                    {r.candidate ? ` · ${r.candidate.name}` : ''}
                  </span>
                </span>
                <span className="flex gap-2">
                  {r.overdue && <Badge tone="danger">Délai dépassé</Badge>}
                  <Badge tone={STATUS_TONES[r.status]}>{PRIVACY_REQUEST_STATUS_LABELS[r.status]}</Badge>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="h-2" />
      {creating && <NewRequestDialog onClose={() => setCreating(false)} />}
      {selected && <RequestDialog key={selected.id} request={selected} canManage={canManage} onClose={() => setSelected(null)} />}
    </Card>
  );
}
