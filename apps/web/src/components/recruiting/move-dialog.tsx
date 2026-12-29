'use client';

import { useState } from 'react';
import { REJECTION_REASONS, WITHDRAWAL_REASONS, type StageDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { TextAreaField } from '@/components/ui/field';

/**
 * Motif standardisé obligatoire pour une sortie (Refusée / Retirée), avec
 * commentaire facultatif (US-05.2). Formulations factuelles, non jugeantes.
 */
export function ReasonDialog({
  stage,
  candidateName,
  onCancel,
  onConfirm,
  pending,
}: {
  stage: StageDto | null;
  candidateName: string;
  onCancel: () => void;
  onConfirm: (reason: string, comment: string) => void;
  pending: boolean;
}) {
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reasons = stage?.category === 'withdrawn' ? WITHDRAWAL_REASONS : REJECTION_REASONS;

  return (
    <Dialog
      open={Boolean(stage)}
      onOpenChange={(open) => {
        if (!open) {
          setReason('');
          setComment('');
          setError(null);
          onCancel();
        }
      }}
      title={stage?.category === 'withdrawn' ? 'Marquer comme retirée' : 'Refuser la candidature'}
      description={`${candidateName} sera déplacé·e vers « ${stage?.label ?? ''} ». Aucun message n’est envoyé automatiquement.`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason) {
            setError('Sélectionnez un motif.');
            return;
          }
          onConfirm(reason, comment);
        }}
        className="flex flex-col gap-4"
      >
        <fieldset aria-describedby={error ? 'reason-error' : undefined}>
          <legend className="mb-2 text-sm font-medium text-neutral-900">Motif</legend>
          <div className="flex flex-col gap-1">
            {Object.entries(reasons).map(([key, label]) => (
              <label key={key} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-neutral-100">
                <input
                  type="radio"
                  name="reason"
                  value={key}
                  checked={reason === key}
                  onChange={() => {
                    setReason(key);
                    setError(null);
                  }}
                  className="size-4 accent-brand-700"
                />
                {label}
              </label>
            ))}
          </div>
          {error && (
            <p id="reason-error" className="mt-1 text-sm text-danger-700">
              {error}
            </p>
          )}
        </fieldset>
        <TextAreaField
          label="Commentaire (facultatif)"
          name="comment"
          rows={3}
          maxLength={1000}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          hint="Visible par l’équipe recrutement uniquement. Restez factuel."
          className="min-h-20"
        />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onCancel}>
            Annuler
          </Button>
          <Button type="submit" loading={pending}>
            Confirmer
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
