'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import {
  CURRENCIES,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  OFFER_DECLINE_REASONS,
  OFFER_SEND_CHANNEL_LABELS,
  OFFER_SEND_CHANNELS,
  OFFER_STATUS_LABELS,
  OFFER_WITHDRAW_REASONS,
  SALARY_PERIOD_LABELS,
  SALARY_PERIODS,
  type OfferDto,
  type OfferStatus,
  type OfferTermsDto,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { formatDay, formatMoney, offerKeys, today, useApplicationOffers } from '@/lib/offers';

const STATUS_TONE: Record<OfferStatus, 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'brand'> = {
  draft: 'neutral',
  pending_approval: 'info',
  approved: 'brand',
  sent: 'info',
  accepted: 'success',
  declined: 'neutral',
  withdrawn: 'neutral',
  expired: 'warning',
};

const STEPS: { status: OfferStatus; label: string }[] = [
  { status: 'draft', label: 'Brouillon' },
  { status: 'pending_approval', label: 'Validation' },
  { status: 'approved', label: 'Validée' },
  { status: 'sent', label: 'Envoyée' },
];

const errorOf = (e: unknown) => (e instanceof Error ? e.message : 'Erreur inattendue');
const fieldsOf = (e: unknown) => (e instanceof ApiError ? e.fields : {});

type Terms = Record<keyof OfferTermsDto, string>;
const emptyTerms = (contractType: string): Terms => ({
  salaryAmount: '',
  currency: 'EUR',
  salaryPeriod: 'yearly',
  variableAmount: '',
  contractType,
  startDate: today(30),
  validUntil: today(7),
  location: '',
  benefits: '',
  note: '',
});
const fromDto = (t: OfferTermsDto): Terms => ({
  salaryAmount: String(t.salaryAmount),
  currency: t.currency,
  salaryPeriod: t.salaryPeriod,
  variableAmount: t.variableAmount == null ? '' : String(t.variableAmount),
  contractType: t.contractType,
  startDate: t.startDate,
  validUntil: t.validUntil,
  location: t.location ?? '',
  benefits: t.benefits ?? '',
  note: t.note ?? '',
});
const toPayload = (t: Terms) => ({
  ...t,
  salaryAmount: t.salaryAmount === '' ? undefined : Number(t.salaryAmount),
  variableAmount: t.variableAmount === '' ? null : Number(t.variableAmount),
});

/** Formulaire des conditions : création ou nouvelle version. */
function TermsDialog({ applicationId, offer, defaultContract, onClose }: { applicationId: string; offer: OfferDto | null; defaultContract: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [t, setT] = useState<Terms>(offer ? fromDto(offer.current.terms) : emptyTerms(defaultContract));
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof Terms) => (e: { target: { value: string } }) => setT((v) => ({ ...v, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () =>
      offer
        ? api('PATCH', `/v1/offers/${offer.id}`, { expectedVersion: offer.version, terms: toPayload(t) })
        : api('POST', `/v1/applications/${applicationId}/offers`, toPayload(t)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: offerKeys.application(applicationId) });
      onClose();
    },
    onError: (e) => {
      setErrors(fieldsOf(e));
      setError(errorOf(e));
    },
  });
  const resets = offer && (offer.status === 'approved' || offer.status === 'sent' || offer.status === 'pending_approval');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={offer ? `Modifier les conditions (version ${offer.current.number + 1})` : 'Préparer une proposition d’embauche'} wide>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {resets && (
          <Alert tone="warning">
            Modifier les conditions crée une nouvelle version : la proposition repasse en brouillon, à faire valider puis renvoyer. La version précédente reste consultable.
          </Alert>
        )}
        <div className="grid gap-4 md:grid-cols-3">
          <TextField label="Rémunération fixe" name="salaryAmount" type="number" min={0} inputMode="numeric" value={t.salaryAmount} onChange={set('salaryAmount')} errors={errors.salaryAmount} required />
          <SelectField label="Devise" name="currency" value={t.currency} onChange={set('currency')} options={CURRENCIES.map((c) => ({ value: c, label: c }))} errors={errors.currency} />
          <SelectField
            label="Périodicité"
            name="salaryPeriod"
            value={t.salaryPeriod}
            onChange={set('salaryPeriod')}
            options={SALARY_PERIODS.map((p) => ({ value: p, label: SALARY_PERIOD_LABELS[p] }))}
            errors={errors.salaryPeriod}
          />
          <TextField label="Variable (facultatif)" name="variableAmount" type="number" min={0} inputMode="numeric" value={t.variableAmount} onChange={set('variableAmount')} errors={errors.variableAmount} hint="Même devise et périodicité." />
          <SelectField
            label="Type de contrat"
            name="contractType"
            value={t.contractType}
            onChange={set('contractType')}
            options={EMPLOYMENT_TYPES.map((c) => ({ value: c, label: EMPLOYMENT_TYPE_LABELS[c] }))}
            errors={errors.contractType}
          />
          <TextField label="Lieu (facultatif)" name="location" value={t.location} onChange={set('location')} errors={errors.location} hint="Par défaut, celui de l’offre." />
          <TextField label="Date de début" name="startDate" type="date" value={t.startDate} onChange={set('startDate')} errors={errors.startDate} required />
          <TextField label="Réponse attendue avant le" name="validUntil" type="date" value={t.validUntil} onChange={set('validUntil')} errors={errors.validUntil} required hint="Passé ce jour, la proposition expire." />
        </div>
        <TextAreaField label="Avantages (facultatif)" name="benefits" rows={3} value={t.benefits} onChange={set('benefits')} errors={errors.benefits} hint="Repris dans le document remis au candidat." />
        <TextAreaField label="Note interne (facultatif)" name="note" rows={2} value={t.note} onChange={set('note')} errors={errors.note} hint="Visible de l’équipe uniquement, jamais dans le document." />
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={save.isPending}>
            {offer ? 'Enregistrer la nouvelle version' : 'Créer le brouillon'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type ActionKind = 'approve' | 'reject' | 'send' | 'outcome' | 'withdraw';

function ActionDialog({ offer, kind, onClose }: { offer: OfferDto; kind: ActionKind; onClose: () => void }) {
  const qc = useQueryClient();
  const [comment, setComment] = useState('');
  const [channel, setChannel] = useState('email');
  const [date, setDate] = useState(today());
  const [outcome, setOutcome] = useState<'accepted' | 'declined'>('accepted');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => {
      const base = { expectedVersion: offer.version };
      switch (kind) {
        case 'approve':
        case 'reject':
          return api('POST', `/v1/offers/${offer.id}/approval`, { ...base, decision: kind, comment: comment || null });
        case 'send':
          return api('POST', `/v1/offers/${offer.id}/send`, { ...base, channel, sentOn: date });
        case 'outcome':
          return api('POST', `/v1/offers/${offer.id}/outcome`, { ...base, outcome, decidedOn: date, declineReason: outcome === 'declined' ? reason : undefined, comment: comment || null });
        case 'withdraw':
          return api('POST', `/v1/offers/${offer.id}/withdraw`, { ...base, reason, comment: comment || null });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: offerKeys.application(offer.applicationId) });
      // L'issue met aussi la candidature à jour (étape, statut, historique).
      qc.invalidateQueries({ queryKey: ['applications', offer.applicationId] });
      onClose();
    },
    onError: (e) => {
      setErrors(fieldsOf(e));
      setError(errorOf(e));
    },
  });
  const titles: Record<ActionKind, string> = {
    approve: 'Valider la proposition',
    reject: 'Demander des modifications',
    send: 'Marquer comme envoyée',
    outcome: 'Enregistrer la réponse du candidat',
    withdraw: 'Retirer la proposition',
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={titles[kind]}>
      <form
        noValidate
        className="flex flex-col gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate();
        }}
      >
        {kind === 'approve' && (
          <p className="text-neutral-800">
            Vous validez la version {offer.current.number} : {formatMoney(offer.current.terms.salaryAmount, offer.current.terms.currency)}{' '}
            {SALARY_PERIOD_LABELS[offer.current.terms.salaryPeriod]}, {EMPLOYMENT_TYPE_LABELS[offer.current.terms.contractType]}, début le {formatDay(offer.current.terms.startDate)}.
          </p>
        )}
        {kind === 'send' && (
          <>
            <p className="text-neutral-800">
              Téléchargez le document de la version {offer.current.number} et transmettez-le par votre canal habituel, puis enregistrez l’envoi ici. TalentFlow n’envoie pas le document lui-même.
            </p>
            <SelectField label="Canal utilisé" name="channel" value={channel} onChange={(e) => setChannel(e.target.value)} options={OFFER_SEND_CHANNELS.map((c) => ({ value: c, label: OFFER_SEND_CHANNEL_LABELS[c] }))} />
            <TextField label="Date d’envoi" name="sentOn" type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} errors={errors.sentOn} />
          </>
        )}
        {kind === 'outcome' && (
          <>
            <fieldset>
              <legend className="mb-2 font-medium text-neutral-900">Réponse</legend>
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2">
                  <input type="radio" name="outcome" className="size-4" checked={outcome === 'accepted'} onChange={() => setOutcome('accepted')} />
                  Acceptée : la candidature passe à « Embauché·e »
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="outcome" className="size-4" checked={outcome === 'declined'} onChange={() => setOutcome('declined')} />
                  Refusée : la candidature passe à « Retirée »
                </label>
              </div>
            </fieldset>
            {outcome === 'declined' && (
              <SelectField
                label="Motif"
                name="declineReason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                options={[{ value: '', label: 'Choisir un motif…' }, ...Object.entries(OFFER_DECLINE_REASONS).map(([value, label]) => ({ value, label }))]}
                errors={errors.declineReason}
              />
            )}
            <TextField label="Date de la réponse" name="decidedOn" type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} errors={errors.decidedOn} />
          </>
        )}
        {kind === 'withdraw' && (
          <>
            <p className="text-neutral-800">La proposition ne pourra plus être envoyée ni acceptée. La candidature reste à son étape : décidez ensuite de la suite.</p>
            <SelectField
              label="Motif"
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              options={[{ value: '', label: 'Choisir un motif…' }, ...Object.entries(OFFER_WITHDRAW_REASONS).map(([value, label]) => ({ value, label }))]}
              errors={errors.reason}
            />
          </>
        )}
        {kind !== 'send' && (
          <TextAreaField
            label={kind === 'reject' ? 'Ce qui doit être revu' : 'Commentaire (facultatif)'}
            name="comment"
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            errors={errors.comment}
            required={kind === 'reject'}
          />
        )}
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" variant={kind === 'withdraw' ? 'danger' : 'primary'} loading={run.isPending}>
            {titles[kind]}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Stepper({ status }: { status: OfferStatus }) {
  const index = STEPS.findIndex((s) => s.status === status);
  if (index < 0) return null;
  return (
    <ol aria-label="Étapes de la proposition" className="flex flex-wrap items-center gap-2 text-xs">
      {STEPS.map((s, i) => (
        <li key={s.status} className="flex items-center gap-2">
          <span
            aria-current={i === index ? 'step' : undefined}
            className={`rounded-full px-2 py-1 font-medium ${i < index ? 'bg-success-100 text-success-700' : i === index ? 'bg-brand-100 text-brand-900' : 'bg-neutral-100 text-neutral-600'}`}
          >
            {i < index ? '✓ ' : ''}
            {s.label}
          </span>
          {i < STEPS.length - 1 && <span aria-hidden className="text-neutral-400">→</span>}
        </li>
      ))}
    </ol>
  );
}

function TermsList({ terms }: { terms: OfferTermsDto }) {
  const rows: [string, string | null][] = [
    ['Rémunération fixe', `${formatMoney(terms.salaryAmount, terms.currency)} ${SALARY_PERIOD_LABELS[terms.salaryPeriod]}`],
    ['Variable', terms.variableAmount != null ? `${formatMoney(terms.variableAmount, terms.currency)} ${SALARY_PERIOD_LABELS[terms.salaryPeriod]}` : null],
    ['Contrat', EMPLOYMENT_TYPE_LABELS[terms.contractType]],
    ['Date de début', formatDay(terms.startDate)],
    ['Réponse attendue avant le', formatDay(terms.validUntil)],
    ['Lieu', terms.location],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-neutral-600">{k}</dt>
            <dd className="text-neutral-950">{v}</dd>
          </div>
        ))}
      {terms.benefits && (
        <div className="sm:col-span-2">
          <dt className="text-xs text-neutral-600">Avantages</dt>
          <dd className="whitespace-pre-line text-neutral-950">{terms.benefits}</dd>
        </div>
      )}
      {terms.note && (
        <div className="sm:col-span-2">
          <dt className="text-xs text-neutral-600">Note interne</dt>
          <dd className="whitespace-pre-line text-neutral-800">{terms.note}</dd>
        </div>
      )}
    </dl>
  );
}

function OfferCard({ offer, defaultContract }: { offer: OfferDto; defaultContract: string }) {
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<ActionKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const submit = useMutation({
    mutationFn: () => api('POST', `/v1/offers/${offer.id}/submit`, { expectedVersion: offer.version }),
    onSuccess: () => qc.invalidateQueries({ queryKey: offerKeys.application(offer.applicationId) }),
    onError: (e) => setError(errorOf(e)),
  });
  const doc = (n: number) => `/api/v1/offers/${offer.id}/versions/${n}/document`;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-heading-sm font-semibold">Proposition d’embauche</h2>
            <Badge tone={STATUS_TONE[offer.status]}>{OFFER_STATUS_LABELS[offer.status]}</Badge>
            <span className="text-xs text-neutral-600">version {offer.current.number}</span>
          </div>
          <Stepper status={offer.status} />
        </div>
        <a href={doc(offer.current.number)} className="text-sm font-medium text-brand-700 hover:underline">
          Télécharger le document (PDF)
        </a>
      </div>

      {offer.status === 'pending_approval' && !offer.can.approve && (
        <p className="mt-3 text-sm text-neutral-700">En attente de validation par le Hiring Manager de l’offre ou un Admin (autre que l’auteur des conditions).</p>
      )}
      {offer.status === 'sent' && offer.sentAt && (
        <p className="mt-3 text-sm text-neutral-700">
          Envoyée le {formatDateTime(offer.sentAt)} ({offer.sentChannel ? OFFER_SEND_CHANNEL_LABELS[offer.sentChannel].toLowerCase() : '—'}), version {offer.sentVersion}. Réponse attendue avant le{' '}
          {formatDay(offer.current.terms.validUntil)}.
        </p>
      )}
      {offer.status === 'draft' && offer.sentVersion && (
        <Alert tone="warning">La version {offer.sentVersion} a déjà été envoyée : la nouvelle version doit être validée puis envoyée à son tour.</Alert>
      )}
      {offer.status === 'expired' && (
        <Alert tone="warning">La date limite est passée sans réponse enregistrée. Vous pouvez préparer une nouvelle proposition ou clore la candidature.</Alert>
      )}

      <div className="mt-4">
        <TermsList terms={offer.current.terms} />
      </div>

      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {offer.can.approve && (
          <>
            <Button onClick={() => setAction('approve')}>Valider</Button>
            <Button variant="secondary" onClick={() => setAction('reject')}>
              Demander des modifications
            </Button>
          </>
        )}
        {offer.can.submit && (
          <Button onClick={() => submit.mutate()} loading={submit.isPending}>
            Soumettre à validation
          </Button>
        )}
        {offer.can.send && <Button onClick={() => setAction('send')}>Marquer comme envoyée</Button>}
        {offer.can.record && <Button onClick={() => setAction('outcome')}>Enregistrer la réponse</Button>}
        {offer.can.edit && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Modifier les conditions
          </Button>
        )}
        {offer.can.withdraw && (
          <Button variant="danger" onClick={() => setAction('withdraw')}>
            Retirer
          </Button>
        )}
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <section>
          <h3 className="mb-2 text-sm font-semibold text-neutral-950">Versions</h3>
          <ul className="flex flex-col gap-2 text-sm">
            {[...offer.versions].reverse().map((v) => (
              <li key={v.number} className="flex flex-wrap items-baseline justify-between gap-2">
                <span>
                  Version {v.number} · {formatDateTime(v.createdAt)}
                  {v.changes.length > 0 && <span className="block text-xs text-neutral-600">Modifié : {v.changes.join(', ')}</span>}
                  {offer.sentVersion === v.number && <span className="block text-xs text-neutral-600">Version envoyée</span>}
                </span>
                <a href={doc(v.number)} className="text-xs font-medium text-brand-700 hover:underline">
                  PDF
                </a>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3 className="mb-2 text-sm font-semibold text-neutral-950">Historique</h3>
          <ol className="flex flex-col gap-2 text-sm">
            {offer.events.map((e) => (
              <li key={e.id}>
                <span className="text-neutral-950">{e.label}</span>
                <span className="text-xs text-neutral-600">
                  {' '}
                  · v{e.version} · {formatDateTime(e.at)}
                  {e.actorName ? ` · ${e.actorName}` : ''}
                </span>
                {e.comment && <span className="block text-xs text-neutral-800">« {e.comment} »</span>}
              </li>
            ))}
          </ol>
        </section>
      </div>

      {editing && <TermsDialog applicationId={offer.applicationId} offer={offer} defaultContract={defaultContract} onClose={() => setEditing(false)} />}
      {action && <ActionDialog offer={offer} kind={action} onClose={() => setAction(null)} />}
    </Card>
  );
}

/** Onglet « Proposition » d'une candidature (US-13.1). */
export function OfferTab({ applicationId, defaultContract }: { applicationId: string; defaultContract: string }) {
  const offers = useApplicationOffers(applicationId);
  const [creating, setCreating] = useState(false);
  if (offers.isPending) return <Skeleton className="h-64 w-full" />;
  if (offers.error) {
    const hidden = offers.error instanceof ApiError && [403, 404].includes(offers.error.status);
    return (
      <Alert tone={hidden ? 'info' : 'danger'} title={hidden ? 'Proposition non consultable' : 'Chargement impossible'}>
        {hidden ? 'Les conditions d’embauche sont réservées au recrutement et au Hiring Manager responsable de l’offre.' : offers.error.message}
      </Alert>
    );
  }
  const [current, ...past] = offers.data.offers;
  const showCurrent = current && (!offers.data.canCreate || current.status === 'accepted');
  return (
    <div className="flex flex-col gap-4">
      {showCurrent ? (
        <OfferCard offer={current} defaultContract={defaultContract} />
      ) : (
        <Card>
          <EmptyState
            title={current ? 'Aucune proposition en cours' : 'Aucune proposition d’embauche'}
            description={offers.data.canCreate ? 'Préparez les conditions : elles seront validées avant d’être envoyées au candidat.' : (offers.data.blocker ?? '')}
          />
          {offers.data.canCreate && (
            <div className="mt-4 flex justify-center">
              <Button onClick={() => setCreating(true)}>Préparer une proposition</Button>
            </div>
          )}
        </Card>
      )}
      {(showCurrent ? past : offers.data.offers).length > 0 && (
        <details className="rounded-md border border-neutral-200 bg-surface px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium text-neutral-900">Propositions précédentes ({(showCurrent ? past : offers.data.offers).length})</summary>
          <ul className="mt-3 flex flex-col gap-2">
            {(showCurrent ? past : offers.data.offers).map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2">
                <Badge tone={STATUS_TONE[o.status]}>{OFFER_STATUS_LABELS[o.status]}</Badge>
                <span>
                  {formatMoney(o.current.terms.salaryAmount, o.current.terms.currency)} {SALARY_PERIOD_LABELS[o.current.terms.salaryPeriod]} · version {o.current.number} ·{' '}
                  {formatDateTime(o.updatedAt)}
                </span>
                <a href={`/api/v1/offers/${o.id}/versions/${o.current.number}/document`} className="text-xs font-medium text-brand-700 hover:underline">
                  PDF
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
      {creating && <TermsDialog applicationId={applicationId} offer={null} defaultContract={defaultContract} onClose={() => setCreating(false)} />}
    </div>
  );
}
