import type { CriterionStage } from './collaboration';
import type {
  AiCategory,
  AiReviewDecision,
  AiRunStatus,
  DraftReason,
  DraftStatus,
  EvidenceStatus,
  GuideLanguage,
  GuideQuestion,
  MissingNoticePolicy,
  StaleReason,
} from './copilot';

export interface AiModelDto {
  provider: string;
  modelId: string;
  version: string;
  region: string;
  approvedAt: string;
  evaluationSuite: string;
  promptVersions: { screening: string; guide: string; rejection: string };
  /** Le fournisseur simulé ne fait appel à aucun service externe. */
  simulated: boolean;
}

export interface AiSettingsDto {
  enabled: boolean;
  missingNoticePolicy: MissingNoticePolicy;
  /** Version de la notice candidat qui contient la mention IA (null : pas encore publiée). */
  aiNoticeVersion: number | null;
  model: AiModelDto;
  version: number;
  updatedAt: string | null;
}

export interface AiEvidenceDto {
  documentId: string;
  documentName: string | null;
  page: number;
  quote: string;
  /** Citation retrouvée telle quelle dans le texte extrait du document. */
  verified: boolean;
}

export interface AiCriterionReviewDto {
  decision: AiReviewDecision;
  correction: string | null;
  correctedStatus: EvidenceStatus | null;
  comment: string | null;
  reviewer: string | null;
  at: string;
}

export interface AiAssessmentDto {
  criterionKey: string;
  label: string;
  required: boolean;
  stage: CriterionStage;
  evidenceStatus: EvidenceStatus;
  observation: string;
  evidence: AiEvidenceDto[];
  limitations: string[];
  review: AiCriterionReviewDto | null;
  /** Historique complet des actions humaines sur ce critère (la plus récente en premier). */
  history: AiCriterionReviewDto[];
}

export interface AiDocumentStateDto {
  documentId: string;
  name: string;
  status: 'ok' | 'empty' | 'failed' | 'unsupported';
  pages: number;
}

export interface AiAnalysisDto {
  id: string;
  applicationId: string;
  status: AiRunStatus;
  category: AiCategory | null;
  criteriaVersion: number;
  modelVersion: string;
  promptVersion: string;
  createdAt: string;
  completedAt: string | null;
  requestedBy: string | null;
  summary: { text: string; criterionKey: string | null; evidence: AiEvidenceDto[] }[];
  assessments: AiAssessmentDto[];
  limitations: string[];
  documents: AiDocumentStateDto[];
  stale: StaleReason[];
  /** Erreur lisible et identifiant pour le support. */
  error: { code: string; message: string; supportId: string } | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  pendingReviews: number;
}

export interface AiApplicationCopilotDto {
  enabled: boolean;
  /** Prérequis manquants pour lancer une analyse (critères, documents, notice). */
  blockers: string[];
  warnings: string[];
  current: AiAnalysisDto | null;
  history: { id: string; status: AiRunStatus; category: AiCategory | null; createdAt: string; criteriaVersion: number; stale: boolean }[];
  permissions: { run: boolean; review: boolean; guides: boolean; rejection: boolean };
}

export interface InterviewGuideDto {
  id: string;
  applicationId: string;
  interviewId: string | null;
  interviewLabel: string | null;
  status: 'draft' | 'shared';
  language: GuideLanguage;
  durationMinutes: number;
  questions: GuideQuestion[];
  version: number;
  criteriaVersion: number;
  modelVersion: string;
  promptVersion: string;
  generatedBy: string | null;
  updatedBy: string | null;
  sharedBy: string | null;
  sharedAt: string | null;
  createdAt: string;
  updatedAt: string;
  header: { jobTitle: string; candidateName: string; stage: string | null };
  versions: { version: number; author: string | null; at: string }[];
  /** Critères de la grille (version du guide), pour relier chaque question à son critère. */
  criteria: { key: string; label: string; definition: string }[];
  canEdit: boolean;
}

export interface RejectionDraftDto {
  id: string;
  applicationId: string;
  status: DraftStatus;
  reason: DraftReason;
  reasonLabel: string;
  criterionKey: string | null;
  criterionLabel: string | null;
  detail: string | null;
  detailedFeedback: boolean;
  language: GuideLanguage;
  subject: string;
  body: string;
  version: number;
  modelVersion: string;
  promptVersion: string;
  generatedBy: string | null;
  reasonConfirmedBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  sentBy: string | null;
  sentAt: string | null;
  communicationId: string | null;
  createdAt: string;
  /** Rendu final (variables résolues) pour la confirmation d'envoi. */
  preview: { to: string | null; subject: string; body: string; blockers: string[] };
  /** Raisons pour lesquelles l'envoi est impossible en l'état. */
  sendBlockers: string[];
}

export interface AiPipelineSummaryDto {
  /** Dossiers analysés dont la revue humaine n'est pas terminée. */
  pendingReview: number;
  byCategory: Record<AiCategory, number>;
  analyzed: number;
}
