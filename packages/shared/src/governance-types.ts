import type {
  AutomationAction,
  AutomationRuleStatus,
  AutomationTrigger,
  ExportStatus,
  PrivacyRequestStatus,
  PrivacyRequestType,
  PurgeMode,
  RetentionTaskKind,
} from './governance';
import type { StageCategory } from './recruiting';

/** Valeur statistique : null quand l'échantillon est insuffisant. */
export interface Stat {
  value: number | null;
  sample: number;
  insufficient: boolean;
}

export interface DurationStat {
  median: number | null;
  p75: number | null;
  sample: number;
  insufficient: boolean;
}

export interface FunnelStepDto {
  key: string;
  label: string;
  reached: number;
  /** Conversion vers l'étape suivante (0..1) ; null pour la dernière ou si échantillon insuffisant. */
  conversionToNext: number | null;
  insufficient: boolean;
}

export interface AnalyticsDashboardDto {
  period: { from: string; to: string; timezone: string };
  filters: { jobId: string | null; department: string | null };
  definitionsVersion: string;
  generatedAt: string;
  activeJobs: number;
  newApplications: number;
  upcomingInterviews: number;
  byStage: { category: StageCategory; count: number }[];
  funnel: FunnelStepDto[];
  timeInStage: ({ key: string; label: string } & DurationStat)[];
  timeToHire: DurationStat;
  timeToFill: DurationStat;
  sources: { key: string; label: string; applications: number; reachedInterview: number; hired: number }[];
  options: { jobs: { id: string; title: string }[]; departments: string[] };
}

export interface ExportDto {
  id: string;
  status: ExportStatus;
  rowCount: number | null;
  includeContact: boolean;
  filters: Record<string, unknown>;
  createdAt: string;
  expiresAt: string | null;
  downloadUrl: string | null;
}

export interface NotificationDto {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface AutomationRuleDto {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  conditions: { jobId: string | null; stageCategory: StageCategory | null; sourceKey: string | null };
  action: AutomationAction;
  delayMinutes: number;
  status: AutomationRuleStatus;
  version: number;
  activatedAt: string | null;
  updatedAt: string;
  stats: { executed: number; skipped: number; failed: number; lastRunAt: string | null };
}

export interface AutomationRunDto {
  id: string;
  ruleVersion: number;
  status: 'scheduled' | 'executed' | 'skipped' | 'failed';
  detail: string | null;
  applicationId: string | null;
  candidateName: string | null;
  createdAt: string;
  executedAt: string | null;
}

export interface ReminderSettingsDto {
  enabled: boolean;
  delayHours: number;
  businessDaysOnly: boolean;
  intervalHours: number;
  maxReminders: number;
  sendEmail: boolean;
}

export interface PrivacyNoticeDto {
  version: number;
  /** Identifiant enregistré dans les traces de collecte (ex. « v3 » ou la notice par défaut). */
  reference: string;
  body: string;
  publishedAt: string | null;
  publishedBy: string | null;
  isDefault: boolean;
}

export interface PrivacySettingsDto {
  activeGraceDays: number;
  archiveYears: number;
  poolMonths: number;
  hiredMonths: number;
  purgeMode: PurgeMode;
  requestDueDays: number;
  version: number;
  updatedAt: string | null;
}

export interface RetentionTaskDto {
  id: string;
  kind: RetentionTaskKind;
  dueAt: string;
  status: 'pending' | 'done' | 'dismissed';
  candidate: { id: string; name: string; legalHold: boolean };
  note: string | null;
  createdAt: string;
}

export interface PrivacyOverviewDto {
  counts: { active: number; pool: number; archived: number; anonymized: number; legalHolds: number; toInform: number; overdueToInform: number; pendingTasks: number; openRequests: number; overdueRequests: number };
  toInform: { candidateId: string; name: string; source: string; dueAt: string | null; overdue: boolean }[];
  legalHolds: { candidateId: string; name: string; reason: string; since: string }[];
  lastRun: { at: string; summary: Record<string, number> } | null;
}

export interface PrivacyRequestEventDto {
  id: string;
  type: string;
  note: string | null;
  actor: { id: string; name: string } | null;
  createdAt: string;
}

export interface PrivacyRequestDto {
  id: string;
  type: PrivacyRequestType;
  status: PrivacyRequestStatus;
  requesterName: string;
  requesterEmail: string;
  details: string | null;
  candidate: { id: string; name: string } | null;
  receivedAt: string;
  dueAt: string;
  overdue: boolean;
  identityMethod: string | null;
  resolution: string | null;
  outcome: 'anonymize' | 'exception' | 'done' | null;
  processorsNotified: boolean;
  version: number;
  events: PrivacyRequestEventDto[];
  accessExportUrl: string | null;
}

export interface CandidatePrivacyDto {
  state: 'active' | 'pool' | 'archived' | 'anonymized';
  poolUntil: string | null;
  legalHold: { reason: string; since: string } | null;
  restricted: boolean;
  infoStatus: 'informed' | 'to_inform' | null;
  infoDueAt: string | null;
  noticeVersion: string | null;
  poolConsent: boolean;
}

export interface ArchivedCandidateDto {
  id: string;
  name: string;
  archivedAt: string;
  applications: { jobTitle: string; status: string; closedAt: string | null; outcomeReason: string | null }[];
  retainUntil: string | null;
}

export interface AuditEventDto {
  id: string;
  action: string;
  label: string;
  resourceType: string;
  resourceId: string | null;
  actor: { id: string; name: string } | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}
