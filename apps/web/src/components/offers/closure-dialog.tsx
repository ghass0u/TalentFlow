'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  CLOSE_REASON_TO_REJECTION,
  JOB_CLOSE_REASONS,
  OFFER_STATUS_LABELS,
  REJECTION_REASONS,
  type ClosureDecision,
  type JobCloseReason,
  type JobClosureResultDto,
  type JobDto,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextAreaField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { offerKeys, useJobClosure } from '@/lib/offers';
import { keys } from '@/lib/recruiting';

type Row = { action: '' | 'keep' | 'reject'; reason: string; templateId: string };

/**
 * Clôture du recrutement (US-13.2) : une action explicite par candidature en
 * cours, puis un récapitulatif à confirmer. Aucun refus ni email implicite.
 */
export function ClosureDialog({ job, onClose }: { job: JobDto; onClose: () => void }) {
  const qc = useQueryClient();
  const closure = useJobClosure(job.id, true);
  const [reasonCode, setReasonCode] = useState<JobCloseReason | ''>('');
  const [comment, setComment] = useState('');
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [step, setStep] = useState<'decide' | 'confirm' | 'done'>('decide');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<JobClosureResultDto | null>(null);

  const data = closure.data;
  useEffect(() => {
    if (!data) return;
    setRows((prev) => Object.fromEntries(data.active.map((a) => [a.applicationId, prev[a.applicationId] ?? { action: '', reason: '', templateId: '' }])));
  }, [data]);

  const defaultReason = reasonCode ? CLOSE_REASON_TO_REJECTION[reasonCode] : 'other';
  const setRow = (id: string, patch: Partial<Row>) => setRows((r) => ({ ...r, [id]: { ...r[id]!, ...patch } }));
  const setAll = (action: 'keep' | 'reject') => {
    if (!data) return;
    setRows(
      Object.fromEntries(
        data.active.map((a) => [
          a.applicationId,
          {
            action,
            reason: rows[a.applicationId]?.reason || defaultReason,
            templateId: rows[a.applicationId]?.templateId || (a.hasEmail && !a.restricted ? (data.defaultTemplateId ?? '') : ''),
          },
        ]),
      ),
    );
  };

  const summary = useMemo(() => {
    const list = Object.values(rows);
    return {
      undecided: list.filter((r) => !r.action).length,
      rejected: list.filter((r) => r.action === 'reject').length,
      emails: list.filter((r) => r.action === 'reject' && r.templateId).length,
      kept: list.filter((r) => r.action === 'keep').length,
    };
  }, [rows]);

  const close = useMutation({
    mutationFn: () =>
      api<{ job: JobDto; result: JobClosureResultDto }>('POST', `/v1/jobs/${job.id}/close`, {
        expectedVersion: data!.version,
        reasonCode,
        comment: comment || null,
        confirm: true,
        decisions: Object.entries(rows).map(([applicationId, r]): ClosureDecision =>
          r.action === 'keep'
            ? { applicationId, action: 'keep' }
            : { applicationId, action: 'reject', reason: r.reason || defaultReason, templateId: r.templateId || null },
        ),
      }),
    onSuccess: (res) => {
      qc.setQueryData(keys.job(job.id), res.job);
      void qc.invalidateQueries({ queryKey: keys.jobs });
      void qc.invalidateQueries({ queryKey: ['jobs', job.id] });
      void qc.invalidateQueries({ queryKey: offerKeys.closure(job.id) });
      setResult(res.result);
      setStep('done');
    },
    onError: (e) => {
      setError(e instanceof ApiError ? e.message : 'Clôture impossible.');
      setStep('decide');
    },
  });

  const rejectionOptions = Object.entries(REJECTION_REASONS).map(([value, label]) => ({ value, label }));
  const templateOptions = [{ value: '', label: 'Pas d’email' }, ...(data?.templates ?? []).map((t) => ({ value: t.id, label: t.name }))];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Clôturer le recrutement" description="L’offre quitte la page carrière et n’accepte plus de candidature." wide>
      {closure.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : closure.error ? (
        <Alert>{closure.error.message}</Alert>
      ) : step === 'done' && result ? (
        <div className="flex flex-col gap-4 text-sm">
          <Alert tone="success" title="Recrutement clôturé">
            {result.rejected} candidature(s) refusée(s), {result.emailsQueued} email(s) en cours d’envoi, {result.kept} candidature(s) gardée(s) en attente.
          </Alert>
          {result.skippedEmails.length > 0 && (
            <Alert tone="warning" title="Emails non envoyés">
              {result.skippedEmails.length} email(s) n’ont pas pu partir ({result.skippedEmails[0]!.reason}). Les refus sont bien enregistrés.
            </Alert>
          )}
          <div className="flex justify-end">
            <Button onClick={onClose}>Fermer</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          {data!.blockingOffers > 0 && (
            <Alert tone="warning" title="Propositions d’embauche en cours">
              Enregistrez la réponse ou retirez les propositions en cours avant de clôturer :
              <ul className="mt-1 list-disc pl-5">
                {data!.active
                  .filter((a) => a.openOffer)
                  .map((a) => (
                    <li key={a.applicationId}>
                      <Link href={`/app/applications/${a.applicationId}?tab=offer`} className="font-medium underline">
                        {a.candidateName}
                      </Link>{' '}
                      ({OFFER_STATUS_LABELS[a.openOffer!.status]})
                    </li>
                  ))}
              </ul>
            </Alert>
          )}
          <p className="text-neutral-800">
            Postes pourvus : <span className="tabular font-medium">{data!.hired}</span> sur <span className="tabular">{data!.openings}</span>.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <SelectField
              label="Motif de clôture"
              name="reasonCode"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value as JobCloseReason)}
              options={[{ value: '', label: 'Choisir un motif…' }, ...Object.entries(JOB_CLOSE_REASONS).map(([value, label]) => ({ value, label }))]}
            />
            <TextAreaField label="Précision (facultatif)" name="comment" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} />
          </div>

          {step === 'decide' && (
            <section aria-labelledby="closure-apps">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 id="closure-apps" className="font-semibold text-neutral-950">
                  Candidatures encore en cours ({data!.active.length})
                </h3>
                {data!.active.length > 0 && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setAll('reject')}>
                      Tout refuser
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setAll('keep')}>
                      Tout garder en attente
                    </Button>
                  </div>
                )}
              </div>
              {data!.active.length === 0 ? (
                <p className="text-neutral-700">Aucune candidature en cours : rien d’autre à décider.</p>
              ) : (
                <ul className="flex max-h-[45vh] flex-col divide-y divide-neutral-100 overflow-y-auto rounded-md border border-neutral-200">
                  {data!.active.map((a) => {
                    const r = rows[a.applicationId] ?? { action: '', reason: '', templateId: '' };
                    return (
                      <li key={a.applicationId} className="grid gap-3 px-3 py-3 md:grid-cols-[minmax(0,1fr)_200px]">
                        <div>
                          <span className="font-medium text-neutral-950">{a.candidateName}</span>
                          <span className="block text-xs text-neutral-600">
                            {a.stageName} · depuis {a.daysInStage} j{a.restricted ? ' · traitement limité' : ''}
                            {!a.hasEmail ? ' · sans email' : ''}
                          </span>
                        </div>
                        <SelectField
                          label="Action"
                          name={`action-${a.applicationId}`}
                          value={r.action}
                          onChange={(e) =>
                            setRow(a.applicationId, {
                              action: e.target.value as Row['action'],
                              reason: r.reason || defaultReason,
                              templateId: r.templateId || (e.target.value === 'reject' && a.hasEmail && !a.restricted ? (data!.defaultTemplateId ?? '') : ''),
                            })
                          }
                          options={[
                            { value: '', label: 'Choisir…' },
                            { value: 'reject', label: 'Refuser' },
                            { value: 'keep', label: 'Garder en attente' },
                          ]}
                        />
                        {r.action === 'reject' ? (
                          <div className="grid gap-2 sm:grid-cols-2 md:col-span-2">
                            <SelectField label="Motif" name={`reason-${a.applicationId}`} value={r.reason || defaultReason} onChange={(e) => setRow(a.applicationId, { reason: e.target.value })} options={rejectionOptions} />
                            <SelectField
                              label="Email"
                              name={`template-${a.applicationId}`}
                              value={r.templateId}
                              disabled={!a.hasEmail || a.restricted}
                              onChange={(e) => setRow(a.applicationId, { templateId: e.target.value })}
                              options={templateOptions}
                            />
                          </div>
                        ) : r.action === 'keep' ? (
                          <p className="text-xs text-neutral-700 md:col-span-2">Reste en cours sur l’offre clôturée, sans email.</p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {step === 'confirm' && (
            <Alert tone="warning" title="Confirmer la clôture">
              <ul className="list-disc pl-5">
                <li>Motif : {JOB_CLOSE_REASONS[reasonCode as JobCloseReason]}</li>
                <li>
                  {summary.rejected} candidature(s) refusée(s), dont {summary.emails} recevront un email
                </li>
                <li>{summary.kept} candidature(s) gardée(s) en attente</li>
              </ul>
              <p className="mt-2">Les refus et emails ne peuvent pas être annulés. Chaque dossier garde ses règles de conservation.</p>
            </Alert>
          )}

          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {step === 'decide' && summary.undecided > 0 && <span className="text-xs text-neutral-700">{summary.undecided} candidature(s) sans action choisie</span>}
            <Button variant="secondary" onClick={step === 'confirm' ? () => setStep('decide') : onClose}>
              {step === 'confirm' ? 'Revenir' : 'Annuler'}
            </Button>
            {step === 'decide' ? (
              <Button disabled={!reasonCode || summary.undecided > 0 || data!.blockingOffers > 0} onClick={() => setStep('confirm')}>
                Vérifier le récapitulatif
              </Button>
            ) : (
              <Button variant="danger" loading={close.isPending} onClick={() => close.mutate()}>
                Clôturer le recrutement
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Réouverture contrôlée : motif obligatoire, l'offre repasse « Suspendue ». */
export function ReopenDialog({ job, onClose }: { job: JobDto; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const reopen = useMutation({
    mutationFn: () => api<JobDto>('POST', `/v1/jobs/${job.id}/reopen`, { expectedVersion: job.version, reason }),
    onSuccess: (updated) => {
      qc.setQueryData(keys.job(job.id), updated);
      void qc.invalidateQueries({ queryKey: keys.jobs });
      onClose();
    },
    onError: (e) => {
      setErrors(e instanceof ApiError ? e.fields : {});
      setError(e instanceof ApiError ? e.message : 'Réouverture impossible.');
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Rouvrir le recrutement"
      description="L’offre repasse « Suspendue » : republiez-la ensuite pour accepter de nouvelles candidatures. Les candidatures refusées à la clôture le restent."
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          reopen.mutate();
        }}
      >
        <TextAreaField label="Motif de réouverture" name="reason" rows={3} required value={reason} onChange={(e) => setReason(e.target.value)} errors={errors.reason} hint="Conservé dans le journal d’audit." />
        {error && !errors.reason && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={reopen.isPending}>
            Rouvrir
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
