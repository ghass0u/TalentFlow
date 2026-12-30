import type {
  CommentVisibility,
  CommunicationStatus,
  InterviewKind,
  InterviewStatus,
  Recommendation,
  ScoreLevel,
  ScorecardCriterion,
} from './collaboration';
import type { ApplicationStatus, JobStatus } from './recruiting';
import type { DocumentDto, MemberRefDto, StageDto } from './recruiting-types';
import type { Role } from './roles';

export interface TeamMemberDto {
  userId: string;
  name: string;
  email: string;
  role: Role;
  addedAt: string;
}

export interface ScorecardTemplateDto {
  id: string;
  version: number;
  criteria: ScorecardCriterion[];
  hideFeedbackUntilSubmitted: boolean;
}

export interface InterviewParticipantDto extends MemberRefDto {
  /** État de sa scorecard pour cet entretien. */
  scorecard: 'none' | 'draft' | 'submitted';
}

export interface InterviewSummaryDto {
  id: string;
  kind: InterviewKind;
  status: InterviewStatus;
  /** upcoming / past (à évaluer ou évalué) / cancelled : calculé côté serveur. */
  phase: 'upcoming' | 'past' | 'cancelled';
  startAt: string;
  endAt: string;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
  candidate: { id: string; name: string };
  job: { id: string; title: string };
  applicationId: string;
  participants: InterviewParticipantDto[];
  /** Scorecard de l'utilisateur courant s'il participe. */
  myScorecard: 'none' | 'draft' | 'submitted' | null;
  /** Scorecard attendue et non soumise 24 h après la fin de l'entretien. */
  scorecardOverdue: boolean;
}

export interface InterviewConflictDto {
  userId: string;
  name: string;
  interviewId: string;
  startAt: string;
  endAt: string;
}

export interface ScorecardAnswerDto {
  level?: ScoreLevel | null;
  note?: string | null;
}

export interface ScorecardDto {
  id: string;
  interviewer: MemberRefDto;
  status: 'draft' | 'submitted';
  criteria: ScorecardCriterion[];
  answers: Record<string, ScorecardAnswerDto>;
  comment: string | null;
  recommendation: Recommendation | null;
  submittedAt: string | null;
  updatedAt: string;
  version: number;
}

export interface InterviewDto extends InterviewSummaryDto {
  instructions: string | null;
  cancelReason: string | null;
  createdBy: MemberRefDto | null;
  version: number;
  /** Contexte minimal (PRD §2.3) : pas de coordonnées, de rémunération ni d'autres candidatures. */
  candidateContext: { headline: string | null; city: string | null; documents: DocumentDto[] };
  criteria: ScorecardCriterion[];
  myScorecardDetail: ScorecardDto | null;
  /** Feedback des autres : masqué tant que l'utilisateur n'a pas soumis, selon la politique de l'offre. */
  otherScorecards: ScorecardDto[];
  otherScorecardsHidden: boolean;
  /** Nombre de scorecards soumises par d'autres (le contenu peut être masqué). */
  otherSubmittedCount: number;
  canManage: boolean;
  canSubmitScorecard: boolean;
}

export interface CommentDto {
  id: string;
  author: MemberRefDto;
  body: string;
  visibility: CommentVisibility;
  createdAt: string;
  updatedAt: string;
  edited: boolean;
  canEdit: boolean;
}

export interface CommunicationDto {
  id: string;
  subject: string;
  body: string;
  /** Masqué pour les rôles à données minimisées. */
  recipient?: string;
  status: CommunicationStatus;
  sentAt: string | null;
  createdAt: string;
  sender: MemberRefDto | null;
}

export type ApplicationEventType =
  | 'application.created'
  | 'stage.changed'
  | 'comment.added'
  | 'comment.deleted'
  | 'interview.scheduled'
  | 'interview.rescheduled'
  | 'interview.cancelled'
  | 'scorecard.submitted'
  | 'scorecard.reopened'
  | 'email.sent'
  | 'email.queued'
  | 'email.failed'
  | 'email.delivered'
  | 'email.bounced';

export interface ApplicationEventDto {
  id: string;
  type: ApplicationEventType;
  at: string;
  actor: MemberRefDto | null;
  summary: string;
  detail?: string | null;
  /** Commentaire ou email complet lorsque l'évènement en porte un. */
  comment?: CommentDto;
  communication?: CommunicationDto;
  interviewId?: string | null;
  private?: boolean;
}

export interface ApplicationDetailDto {
  id: string;
  status: ApplicationStatus;
  version: number;
  appliedAt: string;
  stageEnteredAt: string;
  outcomeReason: string | null;
  source: string | null;
  stage: StageDto;
  candidate: { id: string; name: string; firstName: string; headline: string | null; email?: string | null; hasEmail: boolean };
  job: { id: string; title: string; status: JobStatus; stages: StageDto[] };
  interviews: InterviewSummaryDto[];
  /** Synthèse des scorecards soumises (visible des rôles habilités). */
  scorecards: ScorecardDto[];
  permissions: {
    move: boolean;
    comment: boolean;
    privateNotes: boolean;
    scheduleInterview: boolean;
    sendEmail: boolean;
  };
}

export interface EmailTemplateDto {
  id: string;
  name: string;
  subject: string;
  body: string;
  active: boolean;
  version: number;
  updatedAt: string;
}

export interface EmailPreviewDto {
  to: string | null;
  subject: string;
  body: string;
  unknownVariables: string[];
  missingVariables: string[];
  canSend: boolean;
  blockers: string[];
}
