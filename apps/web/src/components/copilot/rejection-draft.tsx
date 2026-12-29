'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  DRAFT_REASON_INFO,
  DRAFT_REASONS,
  DRAFT_STATUS_LABELS,
  GUIDE_LANGUAGE_LABELS,
  GUIDE_LANGUAGES,
  PIPELINE_REASON_TO_DRAFT,
  type ApplicationDetailDto,
  type DraftReason,
  type GuideLanguage,
  type RejectionDraftDto,
  type RejectionReason,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { collabKeys, useScorecardTemplate } from '@/lib/collaboration';
import { aiKeys, idempotencyKey, useDrafts } from '@/lib/copilot';
import { formatDateTime } from '@/lib/format';
import { useUnsavedChangesWarning } from '@/lib/hooks';

type Errors = Record<string, string[]>;
const toErrors = (e: unknown): Errors =>
  e instanceof ApiError ? (Object.keys(e.fields).length ? { ...e.fields, _: [e.message] } : { _: [e.message] }) : { _: [e instanceof Error ? e.message : 'Erreur inattendue'] };

/** Choix du motif : sélectionné et confirmé par une personne, jamais proposé par l'IA. */
function ReasonFields({
  jobId,
  value,
  onChange,
  errors,
}: {
  jobId: string;
  value: { reason: DraftReason; criterionKey: string; detail: string; confirmed: boolean };
  onChange: (v: Partial<{ reason: DraftReason; criterionKey: string; detail: string; confirmed: boolean }>) => void;
  errors: Errors;
}) {
  const template = useScorecardTemplate(jobId);
  const info = DRAFT_REASON_INFO[value.reason];
  return (
    <>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-neutral-900">Motif confirmé</legend>
        <div className="flex flex-col gap-1">
          {DRAFT_REASONS.map((r) => (
            <label key={r} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-neutral-100">
              <input type="radio" name="reason" className="mt-0.5 size-4 accent-brand-700" checked={value.reason === r} onChange={() => onChange({ reason: r })} />
              <span>
                <span className="font-medium text-neutral-900">{DRAFT_REASON_INFO[r].label}</span>
                <span className="block text-xs text-neutral-700">{DRAFT_REASON_INFO[r].condition}</span>
              </span>
            </label>
          ))}
        </div>
        {errors.reason && <p className="mt-1 text-sm text-danger-700">{errors.reason[0]}</p>}
      </fieldset>
      {info.needsCriterion && (
        <SelectField
          label="Critère concerné"
          name="criterionKey"
          value={value.criterionKey}
          onChange={(e) => onChange({ criterionKey: e.target.value })}
          errors={errors.criterionKey}
          hint="Le point doit avoir été évalué pendant un entretien : un élément absent du CV ne suffit pas."
          options={[{ value: '', label: 'Choisir…' }, ...(template.data?.criteria ?? []).map((c) => ({ value: c.key, label: c.label }))]}
        />
      )}
      {value.reason === 'other' && (
        <TextAreaField label="Motif rédigé" name="detail" className="min-h-20" value={value.detail} onChange={(e) => onChange({ detail: e.target.value })} errors={errors.detail} hint="Fait vérifié du processus, lié au poste." />
      )}
      <label className="flex items-start gap-2 text-sm text-neutral-900">
        <input type="checkbox" className="mt-0.5 size-4" checked={value.confirmed} onChange={(e) => onChange({ confirmed: e.target.checked })} />
        Je confirme que ce motif est exact et lié au poste ou à un fait vérifié du processus.
      </label>
      {errors.reasonConfirmed && <p className="text-sm text-danger-700">{errors.reasonConfirmed[0]}</p>}
    </>
  );
}

function CreateDraft({ application }: { application: ApplicationDetailDto }) {
  const qc = useQueryClient();
  const suggested = PIPELINE_REASON_TO_DRAFT[application.outcomeReason as RejectionReason] ?? 'not_retained';
  const [reason, setReason] = useState({ reason: suggested, criterionKey: '', detail: '', confirmed: false });
  const [detailed, setDetailed] = useState(false);
  const [language, setLanguage] = useState<GuideLanguage>('fr');
  const [errors, setErrors] = useState<Errors>({});
  const create = useMutation({
    mutationFn: () =>
      api<RejectionDraftDto>('POST', `/v1/applications/${application.id}/ai/rejection-drafts`, {
        reason: reason.reason,
        criterionKey: reason.criterionKey || null,
        detail: reason.detail || null,
        reasonConfirmed: reason.confirmed,
        language,
        detailedFeedback: detailed,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: aiKeys.drafts(application.id) }),
    onError: (e) => setErrors(toErrors(e)),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setErrors({});
        create.mutate();
      }}
    >
      <p className="text-sm text-neutral-700">
        Motif proposé d’après le refus enregistré dans le pipeline. Vérifiez-le : le brouillon ne reprend que le motif que vous confirmez.
      </p>
      <ReasonFields jobId={application.job.id} value={reason} onChange={(v) => setReason((r) => ({ ...r, ...v }))} errors={errors} />
      <label className="flex items-start gap-2 text-sm text-neutral-900">
        <input type="checkbox" className="mt-0.5 size-4" checked={detailed} onChange={(e) => setDetailed(e.target.checked)} />
        Expliquer le motif dans le message (sinon : réponse générique et respectueuse)
      </label>
      <SelectField label="Langue du message" name="language" value={language} onChange={(e) => setLanguage(e.target.value as GuideLanguage)} options={GUIDE_LANGUAGES.map((l) => ({ value: l, label: GUIDE_LANGUAGE_LABELS[l] }))} />
      {errors._ && <Alert>{errors._[0]}</Alert>}
      <div>
        <Button type="submit" loading={create.isPending}>
          Préparer le brouillon
        </Button>
      </div>
    </form>
  );
}

function ChangeReasonDialog({ draft, jobId, onClose }: { draft: RejectionDraftDto; jobId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState({ reason: draft.reason, criterionKey: draft.criterionKey ?? '', detail: draft.detail ?? '', confirmed: false });
  const [errors, setErrors] = useState<Errors>({});
  const save = useMutation({
    mutationFn: () =>
      api('PUT', `/v1/rejection-drafts/${draft.id}/reason`, {
        expectedVersion: draft.version,
        reason: value.reason,
        criterionKey: value.criterionKey || null,
        detail: value.detail || null,
        reasonConfirmed: value.confirmed,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: aiKeys.drafts(draft.applicationId) });
      onClose();
    },
    onError: (e) => setErrors(toErrors(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Modifier le motif" description="Si le motif change, le message rédigé devient « à réviser » : régénérez-le ou corrigez-le avant de l’approuver." wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <ReasonFields jobId={jobId} value={value} onChange={(v) => setValue((r) => ({ ...r, ...v }))} errors={errors} />
        {errors._ && <Alert>{errors._[0]}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={save.isPending}>
            Enregistrer le motif
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function SendDialog({ draft, onClose }: { draft: RejectionDraftDto; onClose: () => void }) {
  const qc = useQueryClient();
  const [key] = useState(idempotencyKey);
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api('POST', `/v1/rejection-drafts/${draft.id}/send`, { expectedVersion: draft.version }, { 'idempotency-key': key }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: aiKeys.drafts(draft.applicationId) });
      qc.invalidateQueries({ queryKey: collabKeys.application(draft.applicationId) });
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur inattendue'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Envoyer le message" description="Vérifiez une dernière fois : le message part tel quel." wide>
      <dl className="flex flex-col gap-2 text-sm">
        <div>
          <dt className="text-neutral-600">Destinataire</dt>
          <dd className="font-medium text-neutral-950">{draft.preview.to ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-neutral-600">Objet</dt>
          <dd className="font-medium text-neutral-950">{draft.preview.subject}</dd>
        </div>
        <div>
          <dt className="text-neutral-600">Message</dt>
          <dd className="whitespace-pre-wrap rounded-md border border-neutral-200 bg-neutral-50 p-3 text-neutral-900">{draft.preview.body}</dd>
        </div>
      </dl>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button onClick={() => send.mutate()} loading={send.isPending}>
          Confirmer l’envoi
        </Button>
      </div>
    </Dialog>
  );
}

function DraftEditor({ draft, jobId }: { draft: RejectionDraftDto; jobId: string }) {
  const qc = useQueryClient();
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [reviewed, setReviewed] = useState(false);
  const [reinforced, setReinforced] = useState(false);
  const [dialog, setDialog] = useState<'reason' | 'send' | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const dirty = subject !== draft.subject || body !== draft.body;
  useUnsavedChangesWarning(dirty);
  useEffect(() => {
    setSubject(draft.subject);
    setBody(draft.body);
    setReviewed(false);
  }, [draft.version, draft.subject, draft.body]);
  const refresh = () => {
    setErrors({});
    qc.invalidateQueries({ queryKey: aiKeys.drafts(draft.applicationId) });
  };
  const save = useMutation({ mutationFn: () => api('PATCH', `/v1/rejection-drafts/${draft.id}`, { expectedVersion: draft.version, subject, body }), onSuccess: refresh, onError: (e) => setErrors(toErrors(e)) });
  const regenerate = useMutation({ mutationFn: () => api('POST', `/v1/rejection-drafts/${draft.id}/regenerate`, { expectedVersion: draft.version }), onSuccess: refresh, onError: (e) => setErrors(toErrors(e)) });
  const approve = useMutation({
    mutationFn: () => api('POST', `/v1/rejection-drafts/${draft.id}/approve`, { expectedVersion: draft.version, reviewed, reinforcedReview: reinforced }),
    onSuccess: refresh,
    onError: (e) => setErrors(toErrors(e)),
  });
  const discard = useMutation({ mutationFn: () => api('POST', `/v1/rejection-drafts/${draft.id}/discard`), onSuccess: refresh, onError: (e) => setErrors(toErrors(e)) });
  const reinforcedNeeded = DRAFT_REASON_INFO[draft.reason].reinforced;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={draft.status === 'approved' ? 'info' : draft.status === 'needs_revision' ? 'warning' : 'neutral'}>{DRAFT_STATUS_LABELS[draft.status]}</Badge>
        <span className="text-neutral-800">
          Motif : {draft.reasonLabel}
          {draft.criterionLabel ? ` (${draft.criterionLabel})` : ''}
        </span>
        <Button size="sm" variant="ghost" onClick={() => setDialog('reason')}>
          Modifier le motif
        </Button>
      </div>
      <p className="text-xs text-neutral-700">
        Motif confirmé par {draft.reasonConfirmedBy ?? '—'} · rédigé avec {draft.modelVersion} ({draft.promptVersion}) · {formatDateTime(draft.createdAt)}
        {draft.approvedBy && draft.approvedAt ? ` · approuvé par ${draft.approvedBy} le ${formatDateTime(draft.approvedAt)}` : ''}
      </p>
      {draft.status === 'needs_revision' && (
        <Alert tone="warning" title="Le motif a changé depuis la rédaction">
          Régénérez le message ou corrigez-le vous-même avant de l’approuver.
        </Alert>
      )}
      <TextField label="Objet" name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} errors={errors.subject} />
      <TextAreaField label="Message" name="body" className="min-h-64" value={body} onChange={(e) => setBody(e.target.value)} errors={errors.body} hint="Variables disponibles : {{candidat.prenom}}, {{offre.titre}}, {{organisation.nom}}, {{expediteur.nom}}." />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => save.mutate()} disabled={!dirty} loading={save.isPending}>
          Enregistrer les modifications
        </Button>
        <Button variant="ghost" onClick={() => regenerate.mutate()} disabled={dirty} loading={regenerate.isPending}>
          Régénérer depuis le motif
        </Button>
        <Button variant="danger" onClick={() => discard.mutate()} loading={discard.isPending}>
          Abandonner
        </Button>
      </div>

      <div className="flex flex-col gap-3 border-t border-neutral-200 pt-4">
        <h3 className="text-sm font-semibold text-neutral-950">Validation</h3>
        {draft.status !== 'approved' ? (
          <>
            <label className="flex items-start gap-2 text-sm text-neutral-900">
              <input type="checkbox" className="mt-0.5 size-4" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} disabled={dirty} />
              J’ai relu le destinataire, l’objet et le message.
            </label>
            {reinforcedNeeded && (
              <label className="flex items-start gap-2 text-sm text-neutral-900">
                <input type="checkbox" className="mt-0.5 size-4" checked={reinforced} onChange={(e) => setReinforced(e.target.checked)} disabled={dirty} />
                Motif « Autre » : j’ai vérifié que le texte ne contient ni jugement sur la personne ni information confidentielle.
              </label>
            )}
            <div>
              <Button onClick={() => approve.mutate()} disabled={dirty || !reviewed || draft.status === 'needs_revision' || (reinforcedNeeded && !reinforced)} loading={approve.isPending}>
                Approuver le message
              </Button>
            </div>
          </>
        ) : (
          <div>
            <Button onClick={() => setDialog('send')} disabled={dirty || draft.sendBlockers.length > 0}>
              Envoyer…
            </Button>
          </div>
        )}
        {draft.sendBlockers.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-neutral-700">
            {draft.sendBlockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        )}
        {errors._ && <Alert>{errors._[0]}</Alert>}
      </div>
      {dialog === 'reason' && <ChangeReasonDialog draft={draft} jobId={jobId} onClose={() => setDialog(null)} />}
      {dialog === 'send' && <SendDialog draft={draft} onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Module C : brouillon de refus, après une décision humaine prise dans le pipeline. */
export function RejectionSection({ application, canManage }: { application: ApplicationDetailDto; canManage: boolean }) {
  const drafts = useDrafts(application.id, canManage && application.status === 'rejected');
  if (!canManage) return null;
  if (application.status !== 'rejected') {
    return (
      <Card>
        <h2 className="text-heading-sm font-semibold">Message de refus</h2>
        <p className="mt-1 text-sm text-neutral-700">
          Disponible une fois la décision de ne pas poursuivre prise dans le pipeline. Le Copilot ne rejette aucune candidature et n’envoie rien de lui-même.
        </p>
      </Card>
    );
  }
  const list = drafts.data ?? [];
  const open = list.find((d) => ['draft', 'needs_revision', 'approved'].includes(d.status));
  const sent = list.find((d) => d.status === 'sent');
  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Message de refus</h2>
      <p className="mb-4 mt-1 text-sm text-neutral-700">Le Copilot propose une formulation à partir du motif que vous confirmez. Vous relisez, approuvez, puis envoyez.</p>
      {drafts.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : drafts.error ? (
        <Alert>{drafts.error.message}</Alert>
      ) : sent ? (
        <Alert tone="info" title="Message envoyé">
          Envoyé par {sent.sentBy ?? '—'} le {sent.sentAt ? formatDateTime(sent.sentAt) : '—'} (motif : {sent.reasonLabel}). Le suivi d’envoi apparaît dans l’historique de la candidature.
        </Alert>
      ) : open ? (
        <DraftEditor draft={open} jobId={application.job.id} />
      ) : (
        <CreateDraft application={application} />
      )}
    </Card>
  );
}
