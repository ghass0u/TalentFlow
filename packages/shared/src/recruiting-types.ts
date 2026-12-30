import type {
  ApplicationStatus,
  EmploymentType,
  JobStatus,
  SalaryPeriod,
  StageCategory,
  WorkplaceType,
} from './recruiting';

export interface Page<T> {
  items: T[];
  /** Curseur opaque à renvoyer pour la page suivante ; null s'il n'y en a plus. */
  nextCursor: string | null;
}

export interface MemberRefDto {
  id: string;
  name: string;
}

export interface StageDto {
  id: string;
  key: string;
  label: string;
  category: StageCategory;
  position: number;
  isTerminal: boolean;
}

export interface JobSummaryDto {
  id: string;
  title: string;
  department: string | null;
  location: string | null;
  employmentType: EmploymentType;
  status: JobStatus;
  owner: MemberRefDto | null;
  hiringManager: MemberRefDto | null;
  activeApplications: number;
  publishedAt: string | null;
  updatedAt: string;
}

export interface JobDto extends JobSummaryDto {
  workplaceType: WorkplaceType | null;
  description: string | null;
  /** Absents pour les rôles qui n'ont pas accès à la rémunération. */
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string | null;
  salaryPeriod?: SalaryPeriod | null;
  publicSlug: string | null;
  publicUrl: string | null;
  closedAt: string | null;
  closeReason: string | null;
  /** Motif standardisé de clôture (Lot 5). */
  closeReasonCode: string | null;
  openings: number;
  hired: number;
  createdAt: string;
  version: number;
  stages: StageDto[];
  /** Champs manquants pour pouvoir publier. */
  missingForPublish: string[];
}

export interface SourceDto {
  id: string;
  /** Identifiant stable (conditions d'automatisation, statistiques). */
  key: string;
  name: string;
  category: string;
}

export interface TagDto {
  id: string;
  label: string;
}

export interface ApplicationCardDto {
  id: string;
  candidateId: string;
  candidateName: string;
  headline: string | null;
  city: string | null;
  stageId: string;
  status: ApplicationStatus;
  source: string | null;
  owner: MemberRefDto | null;
  appliedAt: string;
  stageEnteredAt: string;
  tags: TagDto[];
  version: number;
}

export interface PipelineColumnDto {
  stage: StageDto;
  count: number;
  cards: ApplicationCardDto[];
  nextCursor: string | null;
}

export interface PipelineDto {
  job: { id: string; title: string; status: JobStatus };
  columns: PipelineColumnDto[];
}

export interface CandidateSummaryDto {
  id: string;
  firstName: string;
  lastName: string;
  email?: string | null;
  headline: string | null;
  city: string | null;
  tags: TagDto[];
  applicationsCount: number;
  lastActivityAt: string;
}

export interface DocumentDto {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  scanStatus: 'pending' | 'clean' | 'infected';
  createdAt: string;
}

export interface CandidateApplicationDto {
  id: string;
  job: { id: string; title: string; status: JobStatus };
  stage: StageDto;
  status: ApplicationStatus;
  source: string | null;
  appliedAt: string;
  closedAt: string | null;
  outcomeReason: string | null;
  version: number;
}

export interface TimelineEventDto {
  id: string;
  type: 'candidate.created' | 'candidate.updated' | 'application.created' | 'stage.changed' | 'document.added' | 'candidate.merged';
  at: string;
  actor: MemberRefDto | null;
  summary: string;
  detail?: string | null;
  applicationId?: string | null;
}

export interface CandidateDto {
  id: string;
  firstName: string;
  lastName: string;
  /** Champs masqués (absents) pour les rôles à données minimisées. */
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  headline: string | null;
  city: string | null;
  country: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  tags: TagDto[];
  documents: DocumentDto[];
  applications: CandidateApplicationDto[];
  timeline: TimelineEventDto[];
  privacy: { status: 'informed' | 'to_inform'; noticeVersion: string | null; source: string | null; poolConsent: boolean } | null;
  canEdit: boolean;
}

export interface DuplicateMatchDto {
  id: string;
  name: string;
  email?: string | null;
  headline: string | null;
  match: 'email' | 'name';
}

export interface PublicJobSummaryDto {
  slug: string;
  title: string;
  department: string | null;
  location: string | null;
  workplaceType: WorkplaceType | null;
  employmentType: EmploymentType;
  publishedAt: string | null;
}

export interface PublicJobDto extends PublicJobSummaryDto {
  description: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string | null;
  salaryPeriod: SalaryPeriod | null;
  organizationName: string;
  acceptingApplications: boolean;
  privacyNotice: { version: string; text: string };
}

export interface CareersPageDto {
  organizationName: string;
  jobs: PublicJobSummaryDto[];
}
