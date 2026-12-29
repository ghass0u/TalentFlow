'use client';

import Link from 'next/link';
import { INTERVIEW_KIND_LABELS, type ApplicationDetailDto } from '@talentflow/shared';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { formatInterviewSlot } from '@/lib/collaboration';
import { useApplicationCopilot } from '@/lib/copilot';
import { hasPermission, useMe } from '@/lib/session';
import { AnalysisPanel } from './analysis-panel';
import { GuidesSection } from './guide-editor';
import { RejectionSection } from './rejection-draft';

/** Onglet « Copilot IA » d'une candidature : lecture assistée, guide d'entretien, brouillon de refus. */
export function CopilotTab({ application }: { application: ApplicationDetailDto }) {
  const copilot = useApplicationCopilot(application.id);
  const me = useMe();

  if (copilot.isPending) {
    return (
      <Card>
        <Skeleton className="h-6 w-64" />
        <Skeleton className="mt-4 h-40 w-full" />
      </Card>
    );
  }
  if (copilot.error) return <Alert title="Copilot indisponible">{copilot.error.message}</Alert>;

  const data = copilot.data;
  if (!data.enabled) {
    return (
      <Card>
        <EmptyState
          title="Copilot IA désactivé"
          description="Un administrateur peut l’activer après avoir publié la mention IA dans la notice d’information des candidats."
          action={
            hasPermission(me.data, 'ai.settings.manage') ? (
              <Link href="/app/settings/ai" className="text-sm font-medium text-brand-700 hover:underline">
                Ouvrir les paramètres du Copilot
              </Link>
            ) : undefined
          }
        />
      </Card>
    );
  }

  const interviews = application.interviews
    .filter((i) => i.status !== 'cancelled')
    .map((i) => ({ id: i.id, label: `${INTERVIEW_KIND_LABELS[i.kind]} · ${formatInterviewSlot(i.startAt, i.endAt, i.timezone)}` }));

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-neutral-700">
        Le Copilot aide à lire le dossier au regard des critères du poste. Il ne note pas, ne classe pas et ne prend aucune décision : chaque élément se vérifie dans le document d’origine.
      </p>
      <AnalysisPanel data={data} candidateId={application.candidate.id} applicationId={application.id} />
      <GuidesSection applicationId={application.id} interviews={interviews} canManage={data.permissions.guides} />
      <RejectionSection application={application} canManage={data.permissions.rejection} />
    </div>
  );
}
