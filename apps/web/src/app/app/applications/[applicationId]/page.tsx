'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  INTERVIEW_KIND_LABELS,
  REJECTION_REASONS,
  WITHDRAWAL_REASONS,
  type ApplicationDetailDto,
  type StageDto,
} from '@talentflow/shared';
import { CopilotTab } from '@/components/copilot/copilot-tab';
import { OfferTab } from '@/components/offers/offer-tab';
import { CommentComposer } from '@/components/collaboration/comments';
import { EmailDialog } from '@/components/collaboration/email-dialog';
import { InterviewDialog } from '@/components/collaboration/interview-dialog';
import { InterviewStatusBadge } from '@/components/collaboration/interview-status';
import { ScorecardView } from '@/components/collaboration/scorecard';
import { ApplicationTimeline } from '@/components/collaboration/timeline';
import { ReasonDialog } from '@/components/recruiting/move-dialog';
import { ApplicationStatusBadge, Avatar, StageBadge } from '@/components/recruiting/status';
import { Button } from '@/components/ui/button';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { ActionMenu } from '@/components/ui/menu';
import { api, ApiError } from '@/lib/api';
import { collabKeys, formatInterviewSlot, useApplication } from '@/lib/collaboration';
import { formatDate, formatRelative } from '@/lib/format';
import { keys } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

const REASONS: Record<string, string> = { ...REJECTION_REASONS, ...WITHDRAWAL_REASONS };

function MoveMenu({ application }: { application: ApplicationDetailDto }) {
  const queryClient = useQueryClient();
  const [reasonFor, setReasonFor] = useState<StageDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const move = useMutation({
    mutationFn: (v: { to: StageDto; reason?: string; comment?: string }) =>
      api('POST', `/v1/applications/${application.id}/stage-transitions`, {
        toStageId: v.to.id,
        expectedVersion: application.version,
        reason: v.reason,
        comment: v.comment || undefined,
      }),
    onSuccess: () => {
      setError(null);
      setReasonFor(null);
    },
    onError: (err) =>
      setError(err instanceof ApiError && err.code === 'VERSION_CONFLICT' ? 'La candidature a été modifiée entre-temps : informations rechargées.' : err instanceof Error ? err.message : 'Déplacement impossible.'),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: collabKeys.application(application.id) });
      void queryClient.invalidateQueries({ queryKey: collabKeys.timeline(application.id) });
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      void queryClient.invalidateQueries({ queryKey: keys.candidate(application.candidate.id) });
    },
  });
  const select = (to: StageDto) => (to.category === 'rejected' || to.category === 'withdrawn' ? setReasonFor(to) : move.mutate({ to }));
  const stages = application.job.stages.filter((s) => s.id !== application.stage.id).filter((s) => application.status === 'active' || !s.isTerminal);

  return (
    <>
      <ActionMenu
        label="Déplacer la candidature"
        trigger={
          <Button variant="secondary" loading={move.isPending}>
            {application.status === 'active' ? 'Déplacer vers…' : 'Rouvrir…'}
          </Button>
        }
        sections={[
          {
            items: stages.map((s) => ({
              label: s.label,
              onSelect: () => select(s),
              danger: s.category === 'rejected',
              disabled: s.category === 'hired' && application.stage.category !== 'offer',
              hint: s.category === 'hired' && application.stage.category !== 'offer' ? 'Passer d’abord par « Offre »' : undefined,
            })),
          },
        ]}
      />
      {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
      <ReasonDialog
        stage={reasonFor}
        candidateName={application.candidate.name}
        pending={move.isPending}
        onCancel={() => setReasonFor(null)}
        onConfirm={(reason, comment) => reasonFor && move.mutate({ to: reasonFor, reason, comment })}
      />
    </>
  );
}

function Interviews({ application, onPlan }: { application: ApplicationDetailDto; onPlan: () => void }) {
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-heading-sm font-semibold">Entretiens</h2>
        {application.permissions.scheduleInterview && (
          <Button size="sm" variant="secondary" onClick={onPlan}>
            Planifier
          </Button>
        )}
      </div>
      {application.interviews.length === 0 ? (
        <p className="text-sm text-neutral-600">Aucun entretien planifié.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-neutral-100">
          {application.interviews.map((i) => (
            <li key={i.id} className="py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/app/interviews/${i.id}`} className="text-sm font-medium text-neutral-950 hover:text-brand-700 hover:underline">
                  {INTERVIEW_KIND_LABELS[i.kind]} · {formatInterviewSlot(i.startAt, i.endAt, i.timezone)}
                </Link>
                <InterviewStatusBadge interview={i} />
              </div>
              <p className="text-xs text-neutral-600">
                {i.participants.map((p) => `${p.name}${p.scorecard === 'submitted' ? ' ✓' : ''}`).join(', ')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function ApplicationPage() {
  const { applicationId } = useParams<{ applicationId: string }>();
  const application = useApplication(applicationId);
  const [planning, setPlanning] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const initialTab = useSearchParams().get('tab');
  const [tab, setTab] = useState<'activity' | 'feedback' | 'copilot' | 'offer'>(initialTab === 'offer' ? 'offer' : 'activity');
  const { data: me } = useMe();
  const seesOffers = hasPermission(me, 'offers.read');

  if (application.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-16 w-96" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (application.error) {
    const notFound = application.error instanceof ApiError && [403, 404].includes(application.error.status);
    return (
      <Alert title={notFound ? 'Candidature introuvable' : 'Chargement impossible'}>
        {notFound ? 'Cette candidature n’existe pas ou vous n’y avez pas accès.' : application.error.message}
      </Alert>
    );
  }

  const a = application.data;
  return (
    <>
      <nav aria-label="Fil d’Ariane" className="mb-2 text-sm text-neutral-600">
        <Link href={`/app/jobs/${a.job.id}`} className="hover:text-brand-700 hover:underline">
          {a.job.title}
        </Link>{' '}
        / <span className="text-neutral-900">{a.candidate.name}</span>
      </nav>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={a.candidate.name} size="lg" />
          <div>
            <h1 className="text-heading-lg font-semibold text-neutral-950">
              <Link href={`/app/candidates/${a.candidate.id}?application=${a.id}`} className="hover:text-brand-700 hover:underline">
                {a.candidate.name}
              </Link>
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-neutral-700">
              <StageBadge label={a.stage.label} category={a.stage.category} />
              {a.status !== 'active' && <ApplicationStatusBadge status={a.status} />}
              <span>
                depuis {formatRelative(a.stageEnteredAt)} · candidature du {formatDate(a.appliedAt)}
                {a.source ? ` · ${a.source}` : ''}
              </span>
            </div>
            {a.outcomeReason && REASONS[a.outcomeReason] && <p className="mt-1 text-sm text-neutral-700">Motif : {REASONS[a.outcomeReason]}</p>}
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {a.permissions.sendEmail && (
            <Button
              variant="secondary"
              onClick={() => setEmailing(true)}
              disabled={!a.candidate.hasEmail}
              title={a.candidate.hasEmail ? undefined : 'Aucune adresse email sur le profil'}
            >
              Envoyer un email
            </Button>
          )}
          {a.permissions.scheduleInterview && (
            <Button variant="secondary" onClick={() => setPlanning(true)}>
              Planifier un entretien
            </Button>
          )}
          {a.permissions.move && a.job.status !== 'closed' && <MoveMenu application={a} />}
        </div>
      </header>

      <div role="tablist" aria-label="Vues de la candidature" className="mb-4 flex gap-1 border-b border-neutral-200">
        {(
          [
            ['activity', 'Activité'],
            ['feedback', `Évaluations (${a.scorecards.length})`],
            ['copilot', 'Copilot IA'],
            ...(seesOffers ? ([['offer', 'Proposition']] as const) : []),
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === key ? 'border-brand-700 text-brand-700' : 'border-transparent text-neutral-700 hover:text-neutral-950'}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="flex flex-col gap-6">
          {tab === 'offer' ? (
            <OfferTab applicationId={a.id} defaultContract="cdi" />
          ) : tab === 'copilot' ? (
            <CopilotTab application={a} />
          ) : tab === 'activity' ? (
            <>
              {a.permissions.comment && (
                <Card>
                  <CommentComposer applicationId={a.id} allowPrivate={a.permissions.privateNotes} />
                </Card>
              )}
              <Card>
                <h2 className="mb-4 text-heading-sm font-semibold">Historique</h2>
                <ApplicationTimeline applicationId={a.id} />
              </Card>
            </>
          ) : a.scorecards.length === 0 ? (
            <Card>
              <EmptyState title="Aucune évaluation soumise" description="Les évaluations apparaissent ici une fois soumises par les participants aux entretiens." />
            </Card>
          ) : (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-neutral-700">
                Les évaluations éclairent la décision, qui reste humaine : aucun classement ni score n’est calculé automatiquement.
              </p>
              {a.scorecards.map((s) => (
                <ScorecardView key={s.id} scorecard={s} />
              ))}
            </div>
          )}
        </div>
        <aside className="flex flex-col gap-6">
          <Interviews application={a} onPlan={() => setPlanning(true)} />
          {a.candidate.headline && (
            <Card>
              <h2 className="mb-2 text-heading-sm font-semibold">Profil</h2>
              <p className="text-sm text-neutral-800">{a.candidate.headline}</p>
              {a.candidate.email && <p className="mt-1 text-sm text-neutral-700">{a.candidate.email}</p>}
              <Link href={`/app/candidates/${a.candidate.id}?application=${a.id}`} className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">
                Voir la fiche complète
              </Link>
            </Card>
          )}
        </aside>
      </div>

      {planning && <InterviewDialog open={planning} onClose={() => setPlanning(false)} applicationId={a.id} candidateName={a.candidate.name} />}
      {a.permissions.sendEmail && <EmailDialog open={emailing} onClose={() => setEmailing(false)} application={a} />}
    </>
  );
}
