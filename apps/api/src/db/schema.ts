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
