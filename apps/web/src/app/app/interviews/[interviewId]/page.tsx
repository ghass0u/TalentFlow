'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ACCEPTED_CV_MIME, formatInZone, INTERVIEW_KIND_LABELS, type CommentDto, type InterviewDto } from '@talentflow/shared';
import { CommentComposer, CommentItem } from '@/components/collaboration/comments';
import { InterviewDialog } from '@/components/collaboration/interview-dialog';
import { InterviewStatusBadge } from '@/components/collaboration/interview-status';
import { ScorecardForm, ScorecardView } from '@/components/collaboration/scorecard';
import { InterviewGuideCard } from '@/components/copilot/interview-guide-card';
import { Avatar } from '@/components/recruiting/status';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Card, Skeleton } from '@/components/ui/feedback';
import { TextAreaField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { collabKeys, useInterview } from '@/lib/collaboration';
import { formatBytes } from '@/lib/format';
import { hasPermission, useMe } from '@/lib/session';
import { CalendarSyncCard } from '@/components/collaboration/calendar-sync-card';

function CancelDialog({ interview, open, onClose }: { interview: InterviewDto; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: () => api<InterviewDto>('POST', `/v1/interviews/${interview.id}/cancel`, { reason, version: interview.version }),
    onSuccess: (updated) => {
      queryClient.setQueryData(collabKeys.interview(interview.id), updated);
      void queryClient.invalidateQueries({ queryKey: collabKeys.interviews });
      void queryClient.invalidateQueries({ queryKey: collabKeys.application(interview.applicationId) });
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError && err.code === 'VERSION_CONFLICT' ? 'L’entretien a été modifié entre-temps, rechargez la page.' : err instanceof Error ? err.message : 'Annulation impossible.'),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Annuler l’entretien" description="Les participants reçoivent une annulation dans leur calendrier. Le candidat n’est pas prévenu automatiquement.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim()) cancel.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <TextAreaField label="Motif" name="reason" rows={3} required value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-20" />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Retour
          </Button>
          <Button type="submit" variant="danger" loading={cancel.isPending} disabled={!reason.trim()}>
            Annuler l’entretien
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ReopenButton({ scorecardId, interviewId }: { scorecardId: string; interviewId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const reopen = useMutation({
    mutationFn: () => api<InterviewDto>('POST', `/v1/scorecards/${scorecardId}/reopen`, { reason }),
    onSuccess: (updated) => {
      queryClient.setQueryData(collabKeys.interview(interviewId), updated);
      setOpen(false);
    },
  });
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Rouvrir
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title="Rouvrir l’évaluation" description="L’évaluateur pourra de nouveau la modifier. L’opération est tracée.">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) reopen.mutate();
          }}
        >
          <TextAreaField label="Motif" name="reason" rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-16" />
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Annuler
            </Button>
            <Button type="submit" loading={reopen.isPending} disabled={!reason.trim()}>
              Rouvrir
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function TeamComments({ applicationId }: { applicationId: string }) {
  const comments = useQuery({
    queryKey: collabKeys.comments(applicationId),
    queryFn: () => api<CommentDto[]>('GET', `/v1/applications/${applicationId}/comments`),
  });
  return (
    <Card>
      <h2 className="mb-3 text-heading-sm font-semibold">Commentaires d’équipe</h2>
      <div className="flex flex-col gap-3">
        {(comments.data ?? []).filter((c) => c.visibility === 'team').map((c) => (
          <CommentItem key={c.id} comment={c} applicationId={applicationId} />
        ))}
        {comments.data?.length === 0 && <p className="text-sm text-neutral-600">Aucun commentaire.</p>}
        <CommentComposer applicationId={applicationId} allowPrivate={false} />
      </div>
    </Card>
  );
}

export default function InterviewPage() {
  const { interviewId } = useParams<{ interviewId: string }>();
  const { data: me } = useMe();
  const interview = useInterview(interviewId);
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  if (interview.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-16 w-96" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  if (interview.error) {
    const notFound = interview.error instanceof ApiError && interview.error.status === 404;
    return (
      <Alert title={notFound ? 'Entretien introuvable' : 'Chargement impossible'}>
        {notFound ? 'Cet entretien n’existe pas ou vous n’y participez pas.' : interview.error.message}
      </Alert>
    );
  }

  const i = interview.data;
  const canReopen = hasPermission(me, 'scorecards.reopen') && i.canManage;
  const canOpenApplication = hasPermission(me, 'candidates.read');
  const where = [i.location, i.meetingUrl].filter(Boolean);

  return (
    <>
      <nav aria-label="Fil d’Ariane" className="mb-2 text-sm text-neutral-600">
        <Link href="/app/interviews" className="hover:text-brand-700 hover:underline">
          Entretiens
        </Link>{' '}
        / <span className="text-neutral-900">{i.candidate.name}</span>
      </nav>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={i.candidate.name} size="lg" />
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-heading-lg font-semibold text-neutral-950">
                {INTERVIEW_KIND_LABELS[i.kind]} avec {i.candidate.name}
              </h1>
              <InterviewStatusBadge interview={i} />
            </div>
            <p className="mt-1 text-sm text-neutral-700">
              {i.job.title}
              {i.candidateContext.headline ? ` · ${i.candidateContext.headline}` : ''}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {canOpenApplication && (
            <Link href={`/app/applications/${i.applicationId}`} className="inline-flex h-10 items-center rounded-md border border-neutral-300 bg-surface px-4 text-sm font-medium text-neutral-900 hover:bg-neutral-100">
              Voir la candidature
            </Link>
          )}
          {i.canManage && i.status === 'scheduled' && (
            <>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Modifier
              </Button>
              <Button variant="danger" onClick={() => setCancelling(true)}>
                Annuler
              </Button>
            </>
          )}
        </div>
      </header>

      {i.status === 'cancelled' && (
        <div className="mb-6">
          <Alert tone="neutral" title="Entretien annulé">
            {i.cancelReason ? `Motif : ${i.cancelReason}` : 'Aucun motif renseigné.'}
          </Alert>
        </div>
      )}
      {i.scorecardOverdue && i.myScorecard !== 'submitted' && i.canSubmitScorecard && (
        <div className="mb-6">
          <Alert tone="warning" title="Évaluation attendue">
            L’entretien est terminé depuis plus de 24 heures. Pensez à soumettre votre évaluation.
          </Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-6">
          <InterviewGuideCard interviewId={i.id} />
          {i.canSubmitScorecard && i.myScorecardDetail?.status !== 'submitted' ? (
            <Card>
              <h2 className="mb-4 text-heading-sm font-semibold">Votre évaluation</h2>
              <ScorecardForm key={i.myScorecardDetail?.version ?? 0} interview={i} />
            </Card>
          ) : i.myScorecardDetail ? (
            <div>
              <h2 className="mb-3 text-heading-sm font-semibold">Votre évaluation</h2>
              <ScorecardView scorecard={i.myScorecardDetail} title="Vous" />
            </div>
          ) : null}

          <section aria-labelledby="others-title">
            <h2 id="others-title" className="mb-3 text-heading-sm font-semibold">
              Évaluations des autres participants
            </h2>
            {i.otherScorecardsHidden ? (
              <Card>
                <p className="text-sm text-neutral-700">
                  {i.otherSubmittedCount} évaluation(s) déjà soumise(s). Elles s’afficheront une fois la vôtre soumise, pour que chacun donne un avis indépendant.
                </p>
              </Card>
            ) : i.otherScorecards.length === 0 ? (
              <Card>
                <p className="text-sm text-neutral-600">Aucune autre évaluation soumise pour le moment.</p>
              </Card>
            ) : (
              <div className="flex flex-col gap-3">
                {i.otherScorecards.map((s) => (
                  <div key={s.id} className="relative">
                    <ScorecardView scorecard={s} />
                    {canReopen && (
                      <div className="absolute right-3 top-3">
                        <ReopenButton scorecardId={s.id} interviewId={i.id} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="flex flex-col gap-6">
          <Card>
            <h2 className="mb-3 text-heading-sm font-semibold">Informations pratiques</h2>
            <dl className="flex flex-col gap-3 text-sm">
              <div>
                <dt className="text-neutral-600">Date</dt>
                <dd className="text-neutral-950">{formatInZone(i.startAt, i.timezone)}</dd>
              </div>
              <div>
                <dt className="text-neutral-600">Durée</dt>
                <dd className="text-neutral-950">{Math.round((new Date(i.endAt).getTime() - new Date(i.startAt).getTime()) / 60_000)} min</dd>
              </div>
              {where.length > 0 && (
                <div>
                  <dt className="text-neutral-600">Lieu</dt>
                  <dd className="break-words text-neutral-950">
                    {i.location}
                    {i.meetingUrl && (
                      <a href={i.meetingUrl} target="_blank" rel="noreferrer noopener" className="block text-brand-700 underline-offset-2 hover:underline">
                        Rejoindre la visio
                      </a>
                    )}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-neutral-600">Participants</dt>
                <dd>
                  <ul>
                    {i.participants.map((p) => (
                      <li key={p.id} className="flex justify-between gap-2">
                        <span>{p.name}</span>
                        <span className="text-xs text-neutral-600">{p.scorecard === 'submitted' ? 'Évaluation soumise' : p.scorecard === 'draft' ? 'En cours' : 'À faire'}</span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            </dl>
          </Card>
          {i.status === 'scheduled' && <CalendarSyncCard interviewId={i.id} meId={me?.user.id} />}
          {i.instructions && (
            <Card>
              <h2 className="mb-2 text-heading-sm font-semibold">Consignes</h2>
              <p className="whitespace-pre-line text-sm text-neutral-800">{i.instructions}</p>
            </Card>
          )}
          <Card>
            <h2 className="mb-2 text-heading-sm font-semibold">CV</h2>
            {i.candidateContext.documents.length === 0 ? (
              <p className="text-sm text-neutral-600">Aucun document.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {i.candidateContext.documents.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate" title={d.filename}>
                      {d.filename}
                      <span className="block text-xs text-neutral-600">
                        {ACCEPTED_CV_MIME[d.mimeType as keyof typeof ACCEPTED_CV_MIME] ?? 'Fichier'} · {formatBytes(d.size)}
                      </span>
                    </span>
                    <a href={`/api/v1/interviews/${i.id}/documents/${d.id}/download`} className="shrink-0 font-medium text-brand-700 hover:underline">
                      Télécharger
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <TeamComments applicationId={i.applicationId} />
        </aside>
      </div>

      {editing && (
        <InterviewDialog open={editing} onClose={() => setEditing(false)} applicationId={i.applicationId} candidateName={i.candidate.name} interview={i} />
      )}
      <CancelDialog interview={i} open={cancelling} onClose={() => setCancelling(false)} />
    </>
  );
}
