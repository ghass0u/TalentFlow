'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { CandidateDto, CandidatePrivacyDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, Skeleton } from '@/components/ui/feedback';
import { TextAreaField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { govKeys, useCandidatePrivacy } from '@/lib/governance';
import { NewRequestDialog } from './privacy/requests';

const STATE_LABELS: Record<CandidatePrivacyDto['state'], string> = {
  active: 'Base active',
  pool: 'Vivier',
  archived: 'Archivé',
  anonymized: 'Anonymisé',
};

/** Section « Données personnelles » de la fiche candidat (US-11.1, US-11.3). */
export function CandidatePrivacyCard({ candidate, canManage }: { candidate: CandidateDto; canManage: boolean }) {
  const queryClient = useQueryClient();
  const privacy = useCandidatePrivacy(candidate.id);
  const [holding, setHolding] = useState(false);
  const [reason, setReason] = useState('');
  const [requesting, setRequesting] = useState(false);
  const update = (data: CandidatePrivacyDto) => {
    queryClient.setQueryData(govKeys.candidatePrivacy(candidate.id), data);
    void queryClient.invalidateQueries({ queryKey: govKeys.overview });
    void queryClient.invalidateQueries({ queryKey: ['candidates', candidate.id] });
  };
  const inform = useMutation({ mutationFn: () => api<CandidatePrivacyDto>('POST', `/v1/privacy/candidates/${candidate.id}/inform`), onSuccess: update });
  const hold = useMutation({
    mutationFn: () => api<CandidatePrivacyDto>('PUT', `/v1/privacy/candidates/${candidate.id}/legal-hold`, { reason }),
    onSuccess: (d) => {
      update(d);
      setHolding(false);
      setReason('');
    },
  });
  const release = useMutation({ mutationFn: () => api<CandidatePrivacyDto>('POST', `/v1/privacy/candidates/${candidate.id}/legal-hold/release`), onSuccess: update });
  const mutationError = [inform.error, release.error].find(Boolean);

  return (
    <Card>
      <h2 className="mb-3 text-heading-sm font-semibold">Données personnelles</h2>
      {privacy.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : privacy.error ? (
        <Alert>{privacy.error.message}</Alert>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {mutationError && <Alert>{mutationError instanceof ApiError ? mutationError.message : 'Une erreur inattendue est survenue.'}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Badge tone="brand">{STATE_LABELS[privacy.data.state]}</Badge>
            {privacy.data.restricted && <Badge tone="warning">Traitement limité</Badge>}
            {privacy.data.legalHold && <Badge tone="warning">Gel légal</Badge>}
          </div>
          <dl className="flex flex-col gap-2">
            <div>
              <dt className="text-neutral-600">Information</dt>
              <dd>
                {privacy.data.infoStatus === 'informed'
                  ? `Notice transmise${privacy.data.noticeVersion ? ` (${privacy.data.noticeVersion})` : ''}`
                  : privacy.data.infoStatus === 'to_inform'
                    ? `À informer${privacy.data.infoDueAt ? ` avant le ${formatDate(privacy.data.infoDueAt)}` : ''}`
                    : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-neutral-600">Vivier</dt>
              <dd>{privacy.data.poolConsent ? `Accepte d’être recontacté·e${privacy.data.poolUntil ? `, jusqu’au ${formatDate(privacy.data.poolUntil)}` : ''}` : 'Pas de consentement vivier'}</dd>
            </div>
            {privacy.data.legalHold && (
              <div>
                <dt className="text-neutral-600">Gel légal</dt>
                <dd>
                  {privacy.data.legalHold.reason} · depuis le {formatDate(privacy.data.legalHold.since)}
                </dd>
              </div>
            )}
            {privacy.data.restricted && <p className="text-neutral-700">Aucun email ni automatisation ne peut être déclenché pour ce candidat.</p>}
          </dl>
          <div className="flex flex-wrap gap-2">
            {privacy.data.infoStatus === 'to_inform' && (
              <Button size="sm" loading={inform.isPending} disabled={!candidate.email} title={candidate.email ? undefined : 'Ajoutez une adresse email pour envoyer la notice'} onClick={() => inform.mutate()}>
                Envoyer la notice
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setRequesting(true)}>
              Enregistrer une demande RGPD
            </Button>
            {canManage &&
              (privacy.data.legalHold ? (
                <Button size="sm" variant="ghost" loading={release.isPending} onClick={() => release.mutate()}>
                  Lever le gel légal
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setHolding(true)}>
                  Poser un gel légal…
                </Button>
              ))}
          </div>
        </div>
      )}
      {holding && (
        <Dialog open onOpenChange={(o) => !o && setHolding(false)} title="Poser un gel légal" description="Le dossier ne pourra plus être anonymisé ni purgé tant que le gel est en place.">
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              hold.mutate();
            }}
          >
            {hold.error && <Alert>{hold.error.message}</Alert>}
            <TextAreaField label="Motif" name="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} hint="Ex. réclamation reçue, procédure prud’homale." required />
            <div className="flex justify-end gap-3">
              <Button type="button" variant="secondary" onClick={() => setHolding(false)}>
                Annuler
              </Button>
              <Button type="submit" loading={hold.isPending}>
                Poser le gel
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {requesting && <NewRequestDialog candidate={{ id: candidate.id, name: `${candidate.firstName} ${candidate.lastName}`, email: candidate.email }} onClose={() => setRequesting(false)} />}
    </Card>
  );
}
