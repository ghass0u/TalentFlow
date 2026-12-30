import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  APPLICATION_STATUSES,
  COMMENT_VISIBILITIES,
  COMMUNICATION_STATUSES,
  INTERVIEW_KINDS,
  INTERVIEW_STATUSES,
  RECOMMENDATIONS,
  CURRENCIES,
  EMPLOYMENT_TYPES,
  INVITATION_STATUSES,
  JOB_STATUSES,
  MEMBERSHIP_STATUSES,
  PRIVACY_INFO_STATUSES,
  ROLES,
  SALARY_PERIODS,
  STAGE_CATEGORIES,
  WORKPLACE_TYPES,
} from '@talentflow/shared';

/**
 * Conventions (PRD §5.1) :
 * - UUIDv7 générés côté application, jamais d'identifiant séquentiel exposé.
 * - Horodatages en UTC (timestamptz).
 * - Toute table métier porte tenant_id et est protégée par RLS (voir migration rls).
 * - Les tables "système" (users, sessions, signup_requests, outbox) ne sont
 *   accessibles qu'à la connexion propriétaire, via des services dédiés.
 */

const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const roleEnum = pgEnum('member_role', ROLES);
export const membershipStatusEnum = pgEnum('membership_status', MEMBERSHIP_STATUSES);
export const invitationStatusEnum = pgEnum('invitation_status', INVITATION_STATUSES);
export const userStatusEnum = pgEnum('user_status', ['active', 'disabled']);

// ─── Identité (global, hors tenant) ────────────────────────────────────────────

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  email: citext('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  emailVerifiedAt: ts('email_verified_at'),
  status: userStatusEnum('status').notNull().default('active'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Inscription en attente de confirmation d'email : le tenant n'est créé qu'à la confirmation. */
export const signupRequests = pgTable(
  'signup_requests',
  {
    id: uuid('id').primaryKey(),
    email: citext('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    organizationName: text('organization_name').notNull(),
    slug: text('slug').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: ts('expires_at').notNull(),
    consumedAt: ts('consumed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('signup_requests_email_idx').on(t.email)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ─── Tenant ────────────────────────────────────────────────────────────────────

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  locale: text('locale').notNull().default('fr'),
  timezone: text('timezone').notNull().default('Europe/Paris'),
  plan: text('plan').notNull().default('trial'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: roleEnum('role').notNull(),
    status: membershipStatusEnum('status').notNull().default('active'),
    invitedBy: uuid('invited_by').references(() => users.id),
    joinedAt: ts('joined_at'),
    disabledAt: ts('disabled_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('memberships_tenant_user_uq').on(t.tenantId, t.userId),
    index('memberships_user_idx').on(t.userId),
    index('memberships_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    email: citext('email').notNull(),
    role: roleEnum('role').notNull(),
    status: invitationStatusEnum('status').notNull().default('pending'),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    revokedAt: ts('revoked_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    // Une seule invitation en attente par email et par tenant.
    uniqueIndex('invitations_pending_uq')
      .on(t.tenantId, t.email)
      .where(sql`status = 'pending'`),
    index('invitations_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

// ─── Audit & événements ────────────────────────────────────────────────────────

/** Journal immuable (append-only, garanti par trigger + droits). Pas de PII excessive en metadata. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    actorId: uuid('actor_id').references(() => users.id),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: uuid('resource_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('audit_events_tenant_created_idx').on(t.tenantId, t.createdAt)],
);

/** Outbox transactionnel : écrit dans la même transaction que la mutation métier. */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').references(() => tenants.id),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    availableAt: ts('available_at').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    processedAt: ts('processed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('outbox_pending_idx').on(t.availableAt).where(sql`processed_at IS NULL`)],
);

// ─── Recrutement (Lot 1) ───────────────────────────────────────────────────────

export const jobStatusEnum = pgEnum('job_status', JOB_STATUSES);
export const employmentTypeEnum = pgEnum('employment_type', EMPLOYMENT_TYPES);
export const workplaceTypeEnum = pgEnum('workplace_type', WORKPLACE_TYPES);
export const currencyEnum = pgEnum('currency', CURRENCIES);
export const salaryPeriodEnum = pgEnum('salary_period', SALARY_PERIODS);
export const stageCategoryEnum = pgEnum('stage_category', STAGE_CATEGORIES);
export const applicationStatusEnum = pgEnum('application_status', APPLICATION_STATUSES);
export const privacyInfoStatusEnum = pgEnum('privacy_info_status', PRIVACY_INFO_STATUSES);
export const scanStatusEnum = pgEnum('scan_status', ['pending', 'clean', 'infected']);

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    title: text('title').notNull(),
    department: text('department'),
    location: text('location'),
    workplaceType: workplaceTypeEnum('workplace_type'),
    employmentType: employmentTypeEnum('employment_type').notNull(),
    description: text('description'),
    salaryMin: integer('salary_min'),
    salaryMax: integer('salary_max'),
    currency: currencyEnum('currency'),
    salaryPeriod: salaryPeriodEnum('salary_period'),
    status: jobStatusEnum('status').notNull().default('draft'),
    ownerId: uuid('owner_id').references(() => users.id),
    hiringManagerId: uuid('hiring_manager_id').references(() => users.id),
    /** Identifiant public non devinable (titre + suffixe aléatoire). */
    publicSlug: text('public_slug').unique(),
    openedAt: ts('opened_at'),
    publishedAt: ts('published_at'),
    closedAt: ts('closed_at'),
    closeReason: text('close_reason'),
    /** Motif de clôture standardisé (Lot 5) : filled, cancelled, postponed, other. */
    closeReasonCode: text('close_reason_code'),
    /** Nombre de postes à pourvoir (embauches multiples). */
    openings: integer('openings').notNull().default(1),
    /** Masque le feedback des autres évaluateurs tant que l'on n'a pas soumis le sien (PRD §3.3 F). */
    hideFeedbackUntilSubmitted: boolean('hide_feedback_until_submitted').notNull().default(true),
    version: integer('version').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('jobs_tenant_status_idx').on(t.tenantId, t.status),
    index('jobs_tenant_hm_idx').on(t.tenantId, t.hiringManagerId),
  ],
);

/**
 * Étapes propres à chaque offre, copiées depuis le modèle par défaut à la
 * création : modifier le modèle ne change jamais un pipeline en cours.
 */
export const jobStages = pgTable(
  'job_stages',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    key: text('key').notNull(),
    label: text('label').notNull(),
    category: stageCategoryEnum('category').notNull(),
    position: integer('position').notNull(),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [uniqueIndex('job_stages_job_key_uq').on(t.jobId, t.key), index('job_stages_job_idx').on(t.jobId, t.position)],
);

export const sources = pgTable(
  'sources',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [uniqueIndex('sources_tenant_key_uq').on(t.tenantId, t.key)],
);

export const candidates = pgTable(
  'candidates',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    email: citext('email'),
    phone: text('phone'),
    headline: text('headline'),
    city: text('city'),
    country: text('country'),
    linkedinUrl: text('linkedin_url'),
    /** Profil fusionné dans un autre : conservé pour audit et correction, exclu des listes. */
    mergedIntoId: uuid('merged_into_id'),
    /** Lot 3 — conservation : hors base active (archive probatoire à accès restreint). */
    archivedAt: ts('archived_at'),
    anonymizedAt: ts('anonymized_at'),
    /** Vivier : date limite de conservation calculée depuis le dernier contact. */
    poolUntil: ts('pool_until'),
    /** Gel légal (litige…) : bloque toute purge tant qu'il est posé. */
    legalHoldReason: text('legal_hold_reason'),
    legalHoldAt: ts('legal_hold_at'),
    /** Limitation du traitement (droit RGPD) : plus d'emails ni d'automatisations. */
    restrictedAt: ts('restricted_at'),
    version: integer('version').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('candidates_tenant_email_uq')
      .on(t.tenantId, t.email)
      .where(sql`email IS NOT NULL AND merged_into_id IS NULL`),
    index('candidates_tenant_created_idx').on(t.tenantId, t.createdAt),
  ],
);

export const candidateDocuments = pgTable(
  'candidate_documents',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    applicationId: uuid('application_id'),
    storageKey: text('storage_key').notNull(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    checksum: text('checksum').notNull(),
    scanStatus: scanStatusEnum('scan_status').notNull().default('pending'),
    uploadedBy: uuid('uploaded_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('candidate_documents_candidate_idx').on(t.candidateId, t.createdAt)],
);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    label: text('label').notNull(),
    normalized: text('normalized').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('tags_tenant_normalized_uq').on(t.tenantId, t.normalized)],
);

export const candidateTags = pgTable(
  'candidate_tags',
  {
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    tagId: uuid('tag_id').notNull().references(() => tags.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('candidate_tags_uq').on(t.candidateId, t.tagId), index('candidate_tags_tag_idx').on(t.tagId)],
);

export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    currentStageId: uuid('current_stage_id').notNull().references(() => jobStages.id),
    status: applicationStatusEnum('status').notNull().default('active'),
    sourceId: uuid('source_id').references(() => sources.id),
    ownerId: uuid('owner_id').references(() => users.id),
    appliedAt: ts('applied_at').notNull().defaultNow(),
    stageEnteredAt: ts('stage_entered_at').notNull().defaultNow(),
    closedAt: ts('closed_at'),
    outcomeReason: text('outcome_reason'),
    /** Lot 3 : candidature non retenue passée en archive probatoire (hors base active). */
    archivedAt: ts('archived_at'),
    version: integer('version').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // Une seule candidature en cours par personne et par offre (réouverture possible ensuite).
    uniqueIndex('applications_active_uq').on(t.jobId, t.candidateId).where(sql`status = 'active'`),
    index('applications_job_stage_idx').on(t.jobId, t.currentStageId),
    index('applications_candidate_idx').on(t.candidateId, t.createdAt),
    index('applications_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

/** Historique des transitions : append-only (trigger), base du time-in-stage. */
export const applicationStageHistory = pgTable(
  'application_stage_history',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    fromStageId: uuid('from_stage_id').references(() => jobStages.id),
    toStageId: uuid('to_stage_id').notNull().references(() => jobStages.id),
    actorId: uuid('actor_id').references(() => users.id),
    reason: text('reason'),
    comment: text('comment'),
    changedAt: ts('changed_at').notNull().defaultNow(),
  },
  (t) => [index('stage_history_application_idx').on(t.applicationId, t.changedAt)],
);

/** Information RGPD à la collecte (US-11.1) : version de notice, source, vivier facultatif. */
export const candidatePrivacyRecords = pgTable(
  'candidate_privacy_records',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    applicationId: uuid('application_id').references(() => applications.id),
    collectionSource: text('collection_source').notNull(),
    infoStatus: privacyInfoStatusEnum('info_status').notNull(),
    noticeVersion: text('notice_version'),
    noticeAt: ts('notice_at'),
    infoDueAt: ts('info_due_at'),
    poolConsent: boolean('pool_consent').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('privacy_records_candidate_idx').on(t.candidateId, t.createdAt)],
);

/** Clés d'idempotence des commandes sensibles (ex. dépôt de candidature public). */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    resourceId: uuid('resource_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('idempotency_keys_uq').on(t.tenantId, t.scope, t.key)],
);

// ─── Lot 2 : collaboration, entretiens, communication ───────────────────────────

export const interviewKindEnum = pgEnum('interview_kind', INTERVIEW_KINDS);
export const interviewStatusEnum = pgEnum('interview_status', INTERVIEW_STATUSES);
export const recommendationEnum = pgEnum('scorecard_recommendation', RECOMMENDATIONS);
export const scorecardStatusEnum = pgEnum('scorecard_status', ['draft', 'submitted']);
export const commentVisibilityEnum = pgEnum('comment_visibility', COMMENT_VISIBILITIES);
export const communicationStatusEnum = pgEnum('communication_status', COMMUNICATION_STATUSES);

/** Équipe d'une offre (US-06.1) : un Hiring Manager membre de l'équipe obtient le scope de l'offre. */
export const jobTeamMembers = pgTable(
  'job_team_members',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    addedBy: uuid('added_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('job_team_members_uq').on(t.jobId, t.userId), index('job_team_members_user_idx').on(t.tenantId, t.userId)],
);

/** Grille d'évaluation d'une offre ; une nouvelle ligne par version (les soumissions référencent la leur). */
export const scorecardTemplates = pgTable(
  'scorecard_templates',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    version: integer('version').notNull(),
    criteria: jsonb('criteria').notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('scorecard_templates_job_version_uq').on(t.jobId, t.version)],
);

export const interviews = pgTable(
  'interviews',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    kind: interviewKindEnum('kind').notNull(),
    status: interviewStatusEnum('status').notNull().default('scheduled'),
    startAt: ts('start_at').notNull(),
    endAt: ts('end_at').notNull(),
    timezone: text('timezone').notNull(),
    location: text('location'),
    meetingUrl: text('meeting_url'),
    instructions: text('instructions'),
    cancelReason: text('cancel_reason'),
    cancelledAt: ts('cancelled_at'),
    /** Numéro de séquence iCalendar : incrémenté à chaque modification envoyée. */
    sequence: integer('sequence').notNull().default(0),
    externalEventId: text('external_event_id'),
    createdBy: uuid('created_by').references(() => users.id),
    version: integer('version').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('interviews_application_idx').on(t.applicationId, t.startAt),
    index('interviews_tenant_start_idx').on(t.tenantId, t.startAt),
  ],
);

export const interviewParticipants = pgTable(
  'interview_participants',
  {
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    interviewId: uuid('interview_id').notNull().references(() => interviews.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('interview_participants_pk').on(t.interviewId, t.userId),
    index('interview_participants_user_idx').on(t.tenantId, t.userId),
  ],
);

export const scorecardSubmissions = pgTable(
  'scorecard_submissions',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    interviewId: uuid('interview_id').notNull().references(() => interviews.id),
    interviewerId: uuid('interviewer_id').notNull().references(() => users.id),
    templateId: uuid('template_id').notNull().references(() => scorecardTemplates.id),
    answers: jsonb('answers').notNull().default({}),
    comment: text('comment'),
    recommendation: recommendationEnum('recommendation'),
    status: scorecardStatusEnum('status').notNull().default('draft'),
    submittedAt: ts('submitted_at'),
    reopenedAt: ts('reopened_at'),
    version: integer('version').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('scorecard_submissions_uq').on(t.interviewId, t.interviewerId)],
);

/** Journal des soumissions / réouvertures (append-only) pour la timeline et l'audit. */
export const scorecardEvents = pgTable(
  'scorecard_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    submissionId: uuid('submission_id').notNull().references(() => scorecardSubmissions.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    type: text('type', { enum: ['submitted', 'reopened'] }).notNull(),
    actorId: uuid('actor_id').references(() => users.id),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('scorecard_events_application_idx').on(t.applicationId, t.createdAt)],
);

/** Journal des entretiens (planification, déplacement, annulation), append-only. */
export const interviewEvents = pgTable(
  'interview_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    interviewId: uuid('interview_id').notNull().references(() => interviews.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    type: text('type', { enum: ['scheduled', 'rescheduled', 'cancelled'] }).notNull(),
    actorId: uuid('actor_id').references(() => users.id),
    startAt: ts('start_at').notNull(),
    timezone: text('timezone').notNull(),
    reason: text('reason'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('interview_events_application_idx').on(t.applicationId, t.createdAt)],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    authorId: uuid('author_id').notNull().references(() => users.id),
    body: text('body').notNull(),
    visibility: commentVisibilityEnum('visibility').notNull().default('team'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [index('comments_application_idx').on(t.applicationId, t.createdAt)],
);

export const emailTemplates = pgTable(
  'email_templates',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('email_templates_tenant_idx').on(t.tenantId)],
);

/** Message envoyé à un candidat (US-08.1) : le statut reflète l'envoi réel par le fournisseur. */
export const communications = pgTable(
  'communications',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    channel: text('channel', { enum: ['email'] }).notNull().default('email'),
    templateId: uuid('template_id').references(() => emailTemplates.id),
    recipient: citext('recipient').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    status: communicationStatusEnum('status').notNull().default('queued'),
    providerId: text('provider_id'),
    errorCode: text('error_code'),
    sentAt: ts('sent_at'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('communications_application_idx').on(t.applicationId, t.createdAt)],
);

// ─── Pilotage et conformité (Lot 3) ───────────────────────────────────────────

/** Export CSV (US-09.2) : fichier temporaire, téléchargeable par son seul demandeur. */
export const exportsTable = pgTable(
  'exports',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    requestedBy: uuid('requested_by').notNull().references(() => users.id),
    kind: text('kind', { enum: ['applications'] }).notNull().default('applications'),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull(),
    includeContact: boolean('include_contact').notNull().default(false),
    status: text('status', { enum: ['pending', 'ready', 'failed', 'expired'] }).notNull().default('pending'),
    rowCount: integer('row_count'),
    storageKey: text('storage_key'),
    expiresAt: ts('expires_at'),
    completedAt: ts('completed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('exports_user_idx').on(t.tenantId, t.requestedBy, t.createdAt)],
);

/** Notifications dans l'application. `dedupe_key` évite les doublons (rappels, échéances). */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    link: text('link'),
    dedupeKey: text('dedupe_key'),
    readAt: ts('read_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('notifications_user_idx').on(t.tenantId, t.userId, t.createdAt),
    uniqueIndex('notifications_dedupe_uq').on(t.tenantId, t.userId, t.dedupeKey).where(sql`dedupe_key IS NOT NULL`),
  ],
);

export const automationRules = pgTable(
  'automation_rules',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    trigger: text('trigger').notNull(),
    conditions: jsonb('conditions').$type<{ jobId: string | null; stageCategory: string | null; sourceKey: string | null }>().notNull(),
    action: jsonb('action').$type<Record<string, unknown>>().notNull(),
    delayMinutes: integer('delay_minutes').notNull().default(0),
    status: text('status', { enum: ['draft', 'active', 'inactive'] }).notNull().default('draft'),
    version: integer('version').notNull().default(1),
    activatedAt: ts('activated_at'),
    createdBy: uuid('created_by').references(() => users.id),
    updatedBy: uuid('updated_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('automation_rules_tenant_idx').on(t.tenantId, t.status, t.trigger)],
);

/** Une exécution par règle et par événement (idempotence US-10.1). */
export const automationRuns = pgTable(
  'automation_runs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    ruleId: uuid('rule_id').notNull().references(() => automationRules.id),
    ruleVersion: integer('rule_version').notNull(),
    eventId: uuid('event_id').notNull(),
    applicationId: uuid('application_id').references(() => applications.id),
    /** Entretien concerné (déclencheur « entretien planifié ») pour les variables {{entretien.*}}. */
    interviewId: uuid('interview_id').references(() => interviews.id),
    status: text('status', { enum: ['scheduled', 'executed', 'skipped', 'failed'] }).notNull(),
    detail: text('detail'),
    executedAt: ts('executed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('automation_runs_rule_event_uq').on(t.ruleId, t.eventId),
    index('automation_runs_tenant_idx').on(t.tenantId, t.createdAt),
  ],
);

export const reminderSettings = pgTable('reminder_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  enabled: boolean('enabled').notNull().default(true),
  delayHours: integer('delay_hours').notNull().default(24),
  businessDaysOnly: boolean('business_days_only').notNull().default(true),
  intervalHours: integer('interval_hours').notNull().default(24),
  maxReminders: integer('max_reminders').notNull().default(3),
  sendEmail: boolean('send_email').notNull().default(false),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Suivi anti-spam des rappels d'évaluation : un compteur par entretien et par évaluateur. */
export const scorecardReminders = pgTable(
  'scorecard_reminders',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    interviewId: uuid('interview_id').notNull().references(() => interviews.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    count: integer('count').notNull().default(0),
    lastSentAt: ts('last_sent_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('scorecard_reminders_uq').on(t.interviewId, t.userId)],
);

/** Notices de confidentialité publiées (append-only) : la version est tracée à chaque collecte. */
export const privacyNotices = pgTable(
  'privacy_notices',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    version: integer('version').notNull(),
    body: text('body').notNull(),
    publishedBy: uuid('published_by').references(() => users.id),
    publishedAt: ts('published_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('privacy_notices_version_uq').on(t.tenantId, t.version)],
);

export const privacySettings = pgTable('privacy_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  activeGraceDays: integer('active_grace_days').notNull().default(30),
  archiveYears: integer('archive_years').notNull().default(5),
  poolMonths: integer('pool_months').notNull().default(24),
  hiredMonths: integer('hired_months').notNull().default(6),
  purgeMode: text('purge_mode', { enum: ['review', 'automatic'] }).notNull().default('review'),
  requestDueDays: integer('request_due_days').notNull().default(30),
  version: integer('version').notNull().default(0),
  lastRunAt: ts('last_run_at'),
  lastRunSummary: jsonb('last_run_summary').$type<Record<string, number>>(),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Échéance de conservation à traiter par le Privacy Admin (mode « revue »). */
export const retentionTasks = pgTable(
  'retention_tasks',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    kind: text('kind', { enum: ['pool_expired', 'archive_expired', 'hired_expired'] }).notNull(),
    dueAt: ts('due_at').notNull(),
    status: text('status', { enum: ['pending', 'done', 'dismissed'] }).notNull().default('pending'),
    note: text('note'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: ts('resolved_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('retention_tasks_pending_uq').on(t.candidateId, t.kind).where(sql`status = 'pending'`),
    index('retention_tasks_tenant_idx').on(t.tenantId, t.status, t.dueAt),
  ],
);

/** Demande d'exercice de droits (US-11.2). */
export const privacyRequests = pgTable(
  'privacy_requests',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    candidateId: uuid('candidate_id').references(() => candidates.id),
    type: text('type', { enum: ['access', 'rectification', 'erasure', 'restriction', 'opposition'] }).notNull(),
    status: text('status', { enum: ['received', 'verified', 'completed', 'rejected'] }).notNull().default('received'),
    requesterName: text('requester_name').notNull(),
    requesterEmail: citext('requester_email').notNull(),
    details: text('details'),
    receivedAt: ts('received_at').notNull(),
    dueAt: ts('due_at').notNull(),
    identityMethod: text('identity_method'),
    outcome: text('outcome', { enum: ['anonymize', 'exception', 'done'] }),
    resolution: text('resolution'),
    processorsNotified: boolean('processors_notified').notNull().default(false),
    accessExportKey: text('access_export_key'),
    createdBy: uuid('created_by').references(() => users.id),
    completedBy: uuid('completed_by').references(() => users.id),
    completedAt: ts('completed_at'),
    version: integer('version').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('privacy_requests_tenant_idx').on(t.tenantId, t.status, t.dueAt)],
);

/** Preuve de traitement d'une demande (append-only). */
export const privacyRequestEvents = pgTable(
  'privacy_request_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    requestId: uuid('request_id').notNull().references(() => privacyRequests.id),
    type: text('type').notNull(),
    note: text('note'),
    actorId: uuid('actor_id').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('privacy_request_events_idx').on(t.requestId, t.createdAt)],
);

// ─── Copilot IA (spec AI Recruiting Copilot) ─────────────────────────────────

export const aiSettings = pgTable('ai_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  enabled: boolean('enabled').notNull().default(false),
  missingNoticePolicy: text('missing_notice_policy', { enum: ['block', 'review'] }).notNull().default('review'),
  /** Version de la notice candidat qui contient la mention IA. */
  aiNoticeVersion: integer('ai_notice_version'),
  version: integer('version').notNull().default(0),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Texte extrait d'un document, page par page (cache lié à l'empreinte du fichier). */
export const documentTexts = pgTable(
  'document_texts',
  {
    documentId: uuid('document_id').primaryKey().references(() => candidateDocuments.id),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    checksum: text('checksum').notNull(),
    status: text('status', { enum: ['ok', 'empty', 'failed', 'unsupported'] }).notNull(),
    pages: jsonb('pages').$type<string[]>().notNull().default([]),
    extractedAt: ts('extracted_at').notNull().defaultNow(),
  },
);

/** Analyse d'une candidature : la sortie est figée à la fin du traitement, une nouvelle analyse crée une nouvelle ligne. */
export const aiAnalysisRuns = pgTable(
  'ai_analysis_runs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    templateId: uuid('template_id').notNull().references(() => scorecardTemplates.id),
    criteriaVersion: integer('criteria_version').notNull(),
    /** Empreintes des documents analysés : un changement rend l'analyse périmée. */
    documents: jsonb('documents').$type<{ id: string; checksum: string; name: string; status: string; pages: number }[]>().notNull().default([]),
    provider: text('provider').notNull(),
    modelVersion: text('model_version').notNull(),
    promptVersion: text('prompt_version').notNull(),
    status: text('status', { enum: ['queued', 'processing', 'ready_for_review', 'reviewed', 'failed', 'blocked_by_policy'] }).notNull(),
    category: text('category', { enum: ['documented', 'to_clarify', 'incomplete', 'human_check'] }),
    output: jsonb('output'),
    limitations: jsonb('limitations').$type<string[]>().notNull().default([]),
    errorCode: text('error_code'),
    attempts: integer('attempts').notNull().default(0),
    requestedBy: uuid('requested_by').references(() => users.id),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    reviewedAt: ts('reviewed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    index('ai_analysis_runs_application_idx').on(t.applicationId, t.createdAt),
    uniqueIndex('ai_analysis_runs_active_uq').on(t.applicationId).where(sql`status IN ('queued', 'processing')`),
  ],
);

/** Actions humaines sur une observation (append-only) : la sortie d'origine n'est jamais modifiée. */
export const aiReviews = pgTable(
  'ai_reviews',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    runId: uuid('run_id').notNull().references(() => aiAnalysisRuns.id),
    criterionKey: text('criterion_key').notNull(),
    decision: text('decision', { enum: ['confirmed', 'corrected', 'ignored'] }).notNull(),
    correction: text('correction'),
    correctedStatus: text('corrected_status'),
    comment: text('comment'),
    reviewerId: uuid('reviewer_id').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('ai_reviews_run_idx').on(t.runId, t.createdAt)],
);

export const interviewGuides = pgTable(
  'interview_guides',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    interviewId: uuid('interview_id').references(() => interviews.id),
    runId: uuid('run_id').references(() => aiAnalysisRuns.id),
    criteriaVersion: integer('criteria_version').notNull(),
    language: text('language', { enum: ['fr', 'en'] }).notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    status: text('status', { enum: ['draft', 'shared'] }).notNull().default('draft'),
    questions: jsonb('questions').notNull(),
    modelVersion: text('model_version').notNull(),
    promptVersion: text('prompt_version').notNull(),
    version: integer('version').notNull().default(1),
    generatedBy: uuid('generated_by').references(() => users.id),
    updatedBy: uuid('updated_by').references(() => users.id),
    sharedBy: uuid('shared_by').references(() => users.id),
    sharedAt: ts('shared_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('interview_guides_application_idx').on(t.applicationId, t.createdAt), index('interview_guides_interview_idx').on(t.interviewId)],
);

/** Versions d'un guide (append-only) : la version consultée pendant un entretien reste disponible. */
export const interviewGuideVersions = pgTable(
  'interview_guide_versions',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    guideId: uuid('guide_id').notNull().references(() => interviewGuides.id),
    version: integer('version').notNull(),
    questions: jsonb('questions').notNull(),
    authorId: uuid('author_id').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('interview_guide_versions_uq').on(t.guideId, t.version)],
);

export const rejectionDrafts = pgTable(
  'rejection_drafts',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    reason: text('reason').notNull(),
    criterionKey: text('criterion_key'),
    detail: text('detail'),
    detailedFeedback: boolean('detailed_feedback').notNull().default(false),
    language: text('language', { enum: ['fr', 'en'] }).notNull(),
    status: text('status', { enum: ['draft', 'needs_revision', 'approved', 'sent', 'discarded'] }).notNull().default('draft'),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** Motif ayant servi à la génération : s'il change, le brouillon doit être révisé. */
    generatedReason: text('generated_reason').notNull(),
    modelVersion: text('model_version').notNull(),
    promptVersion: text('prompt_version').notNull(),
    version: integer('version').notNull().default(0),
    generatedBy: uuid('generated_by').references(() => users.id),
    reasonConfirmedBy: uuid('reason_confirmed_by').references(() => users.id),
    reasonConfirmedAt: ts('reason_confirmed_at').notNull(),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: ts('approved_at'),
    sentBy: uuid('sent_by').references(() => users.id),
    sentAt: ts('sent_at'),
    communicationId: uuid('communication_id').references(() => communications.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('rejection_drafts_application_idx').on(t.applicationId, t.createdAt),
    uniqueIndex('rejection_drafts_open_uq').on(t.applicationId).where(sql`status IN ('draft', 'needs_revision', 'approved')`),
  ],
);

// ─── Connecteurs (Lot 4) ──────────────────────────────────────────────────────

/**
 * Connexion à un fournisseur (PRD §5.1 IntegrationConnection). Agenda : une par
 * utilisateur. Slack : une par tenant (user_id nul). Les jetons sont chiffrés
 * (AES-256-GCM) et effacés à la déconnexion.
 */
export const integrationConnections = pgTable(
  'integration_connections',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').references(() => users.id),
    provider: text('provider', { enum: ['google_calendar', 'microsoft_calendar', 'slack'] }).notNull(),
    kind: text('kind', { enum: ['calendar', 'chat'] }).notNull(),
    status: text('status', { enum: ['active', 'expired', 'error', 'revoked'] }).notNull().default('active'),
    account: text('account'),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    encryptedTokens: text('encrypted_tokens'),
    tokenExpiresAt: ts('token_expires_at'),
    /** Agenda : { syncEnabled, calendarId }. Slack : { channelId, channelName, events }. */
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    lastSyncAt: ts('last_sync_at'),
    lastErrorCode: text('last_error_code'),
    lastErrorAt: ts('last_error_at'),
    version: integer('version').notNull().default(0),
    connectedBy: uuid('connected_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    disconnectedAt: ts('disconnected_at'),
  },
  (t) => [
    uniqueIndex('integration_connections_calendar_uq').on(t.tenantId, t.userId).where(sql`kind = 'calendar' AND status <> 'revoked'`),
    uniqueIndex('integration_connections_chat_uq').on(t.tenantId, t.provider).where(sql`kind = 'chat' AND status <> 'revoked'`),
  ],
);

/** État OAuth en cours (anti-CSRF, PKCE) : usage unique, 10 minutes. */
export const oauthStates = pgTable('oauth_states', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  provider: text('provider').notNull(),
  stateHash: text('state_hash').notNull().unique(),
  encryptedVerifier: text('encrypted_verifier').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Synchronisation d'un entretien dans l'agenda d'un participant (US-07.2). */
export const calendarSyncs = pgTable(
  'calendar_syncs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    interviewId: uuid('interview_id').notNull().references(() => interviews.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    connectionId: uuid('connection_id').notNull().references(() => integrationConnections.id),
    provider: text('provider').notNull(),
    calendarId: text('calendar_id'),
    externalEventId: text('external_event_id'),
    status: text('status', { enum: ['pending', 'synced', 'retrying', 'failed', 'revoked', 'removed'] }).notNull().default('pending'),
    /** Séquence de l'entretien reflétée chez le fournisseur. */
    syncedSequence: integer('synced_sequence'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at'),
    lastErrorCode: text('last_error_code'),
    lastErrorAt: ts('last_error_at'),
    syncedAt: ts('synced_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('calendar_syncs_interview_user_uq').on(t.interviewId, t.userId), index('calendar_syncs_status_idx').on(t.tenantId, t.status)],
);

/** Journal des notifications Slack (US-12.2) : texte sans donnée candidat. */
export const slackDeliveries = pgTable(
  'slack_deliveries',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    connectionId: uuid('connection_id').notNull().references(() => integrationConnections.id),
    event: text('event').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    channelId: text('channel_id').notNull(),
    text: text('text').notNull(),
    status: text('status', { enum: ['queued', 'sent', 'failed'] }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    errorCode: text('error_code'),
    externalId: text('external_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    sentAt: ts('sent_at'),
  },
  (t) => [uniqueIndex('slack_deliveries_dedupe_uq').on(t.tenantId, t.dedupeKey), index('slack_deliveries_created_idx').on(t.tenantId, t.createdAt)],
);

/**
 * Webhooks reçus (déduplication par identifiant d'événement du fournisseur).
 * Table système : pas de tenant connu à la réception, accès propriétaire uniquement.
 */
export const webhookReceipts = pgTable('webhook_receipts', {
  id: text('id').primaryKey(),
  source: text('source').notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
});

/**
 * « Monde extérieur » des fournisseurs simulés (agendas, Slack) : ce qui vivrait
 * chez Google, Microsoft ou Slack. Table système, hors tenant, jamais exposée
 * au rôle applicatif.
 */
export const simulatedProviderRecords = pgTable(
  'simulated_provider_records',
  {
    id: uuid('id').primaryKey(),
    provider: text('provider').notNull(),
    kind: text('kind', { enum: ['code', 'token', 'event', 'message', 'account'] }).notNull(),
    key: text('key').notNull(),
    account: text('account').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('simulated_provider_records_uq').on(t.provider, t.kind, t.key), index('simulated_provider_records_account_idx').on(t.provider, t.account, t.kind)],
);

// ─── Lot 5 : offres d'embauche ────────────────────────────────────────────────

/**
 * Proposition d'offre d'embauche (US-13.1). Données sensibles : la rémunération
 * vit dans les versions, lisibles seulement par Admin, Recruteur et Hiring
 * Manager de l'offre. Une seule offre en cours par candidature.
 */
export const offers = pgTable(
  'offers',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    applicationId: uuid('application_id').notNull().references(() => applications.id),
    jobId: uuid('job_id').notNull().references(() => jobs.id),
    candidateId: uuid('candidate_id').notNull().references(() => candidates.id),
    status: text('status', { enum: ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'declined', 'withdrawn', 'expired'] }).notNull().default('draft'),
    /** Numéro de la version courante des conditions. */
    currentVersion: integer('current_version').notNull().default(1),
    /** Verrou optimiste. */
    version: integer('version').notNull().default(0),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: ts('approved_at'),
    sentAt: ts('sent_at'),
    sentChannel: text('sent_channel'),
    sentVersion: integer('sent_version'),
    decidedAt: ts('decided_at'),
    declineReason: text('decline_reason'),
    withdrawReason: text('withdraw_reason'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('offers_open_uq').on(t.applicationId).where(sql`status IN ('draft', 'pending_approval', 'approved', 'sent')`),
    index('offers_tenant_status_idx').on(t.tenantId, t.status),
    index('offers_job_idx').on(t.jobId),
  ],
);

/** Versions des conditions (append-only) : toute modification crée une version et son document. */
export const offerVersions = pgTable(
  'offer_versions',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    offerId: uuid('offer_id').notNull().references(() => offers.id),
    number: integer('number').notNull(),
    terms: jsonb('terms').$type<Record<string, unknown>>().notNull(),
    changes: jsonb('changes').$type<string[]>().notNull().default([]),
    documentKey: text('document_key'),
    documentChecksum: text('document_checksum'),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('offer_versions_number_uq').on(t.offerId, t.number)],
);

/** Historique de l'offre (append-only) : soumission, validation, envoi, issue. */
export const offerEvents = pgTable(
  'offer_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    offerId: uuid('offer_id').notNull().references(() => offers.id),
    type: text('type').notNull(),
    version: integer('version').notNull(),
    actorId: uuid('actor_id').references(() => users.id),
    comment: text('comment'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('offer_events_offer_idx').on(t.offerId, t.createdAt)],
);
