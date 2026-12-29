'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Alert, Card, Skeleton } from '@/components/ui/feedback';
import { aiKeys, useInterviewGuide } from '@/lib/copilot';
import { GuideEditor } from './guide-editor';

/** Guide partagé sur la page de l'entretien : visible des participants, adaptable, versionné. */
export function InterviewGuideCard({ interviewId }: { interviewId: string }) {
  const qc = useQueryClient();
  const guide = useInterviewGuide(interviewId);
  if (guide.isPending) return <Skeleton className="h-32 w-full" />;
  // Pas de droit ou Copilot désactivé : rien à afficher.
  if (guide.error) return null;
  const g = guide.data.guide;
  if (!g) return null;
  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Guide d’entretien</h2>
      <p className="mb-4 mt-1 text-sm text-neutral-700">
        Préparé avec le Copilot IA, relu et partagé par {g.sharedBy ?? 'l’équipe de recrutement'}. Posez les questions communes à toutes les personnes reçues ; vos niveaux se saisissent dans l’évaluation.
      </p>
      {g.status !== 'shared' ? (
        <Alert tone="info">Le guide n’est pas encore partagé.</Alert>
      ) : (
        <GuideEditor guide={g} invalidate={() => qc.invalidateQueries({ queryKey: aiKeys.interviewGuide(interviewId) })} />
      )}
    </Card>
  );
}
