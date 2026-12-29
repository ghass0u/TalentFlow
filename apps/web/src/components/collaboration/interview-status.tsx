import type { InterviewSummaryDto } from '@talentflow/shared';
import { Badge } from '@/components/ui/feedback';

/** Statut lisible d'un entretien, toujours écrit en texte. */
export function InterviewStatusBadge({ interview }: { interview: InterviewSummaryDto }) {
  if (interview.phase === 'cancelled') return <Badge>Annulé</Badge>;
  if (interview.phase === 'upcoming') return <Badge tone="brand">À venir</Badge>;
  if (interview.scorecardOverdue) return <Badge tone="warning">Évaluation en retard</Badge>;
  const done = interview.participants.every((p) => p.scorecard === 'submitted');
  return done ? <Badge tone="success">Évalué</Badge> : <Badge tone="info">À évaluer</Badge>;
}
