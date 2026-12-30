import { z } from 'zod';
import type { StageCategory } from './recruiting';

// ─── Analytics (EP-09) ────────────────────────────────────────────────────────

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date au format AAAA-MM-JJ');

export const analyticsQuerySchema = z
  .object({
    from: isoDate,
    to: isoDate,
    jobId: z.uuid().optional(),
    department: z.string().trim().max(120).optional(),
  })
  .refine((q) => q.from <= q.to, { message: 'La date de début doit précéder la date de fin', path: ['to'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 731, { message: 'Période limitée à 2 ans', path: ['from'] });
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

/** En dessous de ce volume, un taux ou une médiane n'est pas affiché (US-09.1). */
export const ANALYTICS_MIN_SAMPLE = 5;

/** Version des définitions KPI : changer une définition = nouvelle version affichée. */
export const KPI_DEFINITIONS_VERSION = 'kpi-2026-12';
export const KPI_DEFINITIONS = {
  activeJobs: 'Offres au statut « Ouverte » à la date du jour.',
  newApplications: 'Candidatures reçues pendant la période.',
  byStage: 'Candidatures en cours, par catégorie de l’étape où elles se trouvent aujourd’hui.',
  upcomingInterviews: 'Entretiens planifiés, non annulés, dont le début est à venir.',
  funnel:
    'Cohorte des candidatures reçues pendant la période. Une candidature « atteint » une étape si elle y est entrée ou est allée au-delà. Conversion = candidatures ayant atteint l’étape suivante / candidatures ayant atteint l’étape.',
  timeInStage:
    'Durée entre l’entrée dans une étape et la sortie de cette étape, pour les sorties survenues pendant la période. Médiane et 75e centile, en jours.',
  timeToHire:
    'Date de passage à « Embauché » − date d’ouverture de l’offre, pour les embauches de la période. Remplacée par la date d’acceptation de l’offre au Lot 5.',
  timeToFill: 'Date de passage à « Embauché » − date de publication de l’offre, pour les embauches de la période.',
  sources: 'Candidatures reçues pendant la période, par source, avec celles ayant atteint un entretien ou l’embauche.',
} as const;

export const FUNNEL_CATEGORIES: readonly StageCategory[] = ['new', 'screening', 'interview', 'offer', 'hired'];
export const STAGE_CATEGORY_LABELS: Record<StageCategory, string> = {
  new: 'Nouvelles',
  screening: 'Présélection',
  interview: 'Entretiens',
  offer: 'Offre',
  hired: 'Embauche',
  rejected: 'Refusées',
  withdrawn: 'Retirées',
};

// ─── Exports CSV (US-09.2) ─────────────────────────────────────────────────────

export const createExportSchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  jobId: z.uuid().optional(),
  status: z.enum(['active', 'hired', 'rejected', 'withdrawn']).optional(),
  /** Colonnes de coordonnées (email, téléphone) : données personnelles supplémentaires. */
  includeContact: z.boolean().default(false),
});
export type CreateExportInput = z.infer<typeof createExportSchema>;
export const EXPORT_SYNC_LIMIT = 1000;
export const EXPORT_TTL_MINUTES = 60;
export const EXPORT_STATUSES = ['pending', 'ready', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
export const EXPORT_STATUS_LABELS: Record<ExportStatus, string> = {
  pending: 'En préparation',
  ready: 'Prêt',
  failed: 'Échec',
  expired: 'Expiré',
};

/** Neutralise les formules (=, +, -, @, tabulation, retour chariot) et échappe pour un CSV `;`. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ─── Automatisations (EP-10) ───────────────────────────────────────────────────

export const AUTOMATION_TRIGGERS = ['application.created', 'application.stage_entered', 'interview.scheduled'] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];
export const AUTOMATION_TRIGGER_LABELS: Record<AutomationTrigger, string> = {
  'application.created': 'Nouvelle candidature',
  'application.stage_entered': 'Candidature entrée dans une étape',
  'interview.scheduled': 'Entretien planifié',
};

/**
 * Actions autorisées : aucune ne déplace, ne rejette ni ne classe une candidature
 * (PRD §1.1). Aucune ne produit d'événement métier : pas de boucle possible.
 */
export const AUTOMATION_ACTIONS = ['notify', 'send_email', 'add_tag'] as const;
export type AutomationActionType = (typeof AUTOMATION_ACTIONS)[number];
export const AUTOMATION_ACTION_LABELS: Record<AutomationActionType, string> = {
  notify: 'Notifier l’équipe',
  send_email: 'Envoyer un email au candidat',
  add_tag: 'Ajouter une étiquette',
};
export const NOTIFY_RECIPIENTS = ['owner', 'hiring_manager', 'team'] as const;
export type NotifyRecipient = (typeof NOTIFY_RECIPIENTS)[number];
export const NOTIFY_RECIPIENT_LABELS: Record<NotifyRecipient, string> = {
  owner: 'Recruteur responsable',
  hiring_manager: 'Hiring Manager de l’offre',
  team: 'Toute l’équipe de l’offre',
};
export const AUTOMATION_RULE_STATUSES = ['draft', 'active', 'inactive'] as const;
export type AutomationRuleStatus = (typeof AUTOMATION_RULE_STATUSES)[number];
export const AUTOMATION_RULE_STATUS_LABELS: Record<AutomationRuleStatus, string> = {
  draft: 'Brouillon',
  active: 'Active',
  inactive: 'Désactivée',
};
export const AUTOMATION_DELAYS = [0, 60, 240, 1440, 2880] as const;
/** Exécutions maximales par tenant et par jour (US-10.1 : quota). */
export const AUTOMATION_DAILY_QUOTA = 500;

export const automationConditionsSchema = z.object({
  jobId: z.uuid().nullable().default(null),
  stageCategory: z.enum(['new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn']).nullable().default(null),
  sourceKey: z.string().max(64).nullable().default(null),
});
export const automationActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('notify'), recipients: z.enum(NOTIFY_RECIPIENTS) }),
  z.object({ type: z.literal('send_email'), templateId: z.uuid('Modèle requis') }),
  z.object({ type: z.literal('add_tag'), tagLabel: z.string().trim().min(1, 'Étiquette requise').max(40) }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const automationRuleSchema = z.object({
  name: z.string().trim().min(1, 'Nom requis').max(120),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditions: automationConditionsSchema.default({ jobId: null, stageCategory: null, sourceKey: null }),
  action: automationActionSchema,
  delayMinutes: z.coerce
    .number()
    .int()
    .refine((v) => (AUTOMATION_DELAYS as readonly number[]).includes(v), 'Délai non proposé')
    .default(0),
});
export type AutomationRuleInput = z.infer<typeof automationRuleSchema>;
export const updateAutomationRuleSchema = automationRuleSchema.extend({ version: z.number().int().nonnegative() });

export const reminderSettingsSchema = z.object({
  enabled: z.boolean(),
  delayHours: z.coerce.number().int().min(1).max(240),
  businessDaysOnly: z.boolean(),
  intervalHours: z.coerce.number().int().min(12).max(168),
  maxReminders: z.coerce.number().int().min(1).max(5),
  /** false = notification dans l'application seulement (rappel silencieux). */
  sendEmail: z.boolean(),
});
export type ReminderSettingsInput = z.infer<typeof reminderSettingsSchema>;

// ─── RGPD (EP-11) ─────────────────────────────────────────────────────────────

export const publishNoticeSchema = z.object({
  body: z.string().trim().min(200, 'La notice doit faire au moins 200 caractères').max(20_000),
});

export const PURGE_MODES = ['review', 'automatic'] as const;
export type PurgeMode = (typeof PURGE_MODES)[number];
export const privacySettingsSchema = z.object({
  /** Jours en base active après la clôture d'une candidature non retenue. */
  activeGraceDays: z.coerce.number().int().min(0).max(365),
  /** Archivage probatoire : années après la date à laquelle le poste est pourvu (L.1134-5). */
  archiveYears: z.coerce.number().int().min(1).max(10),
  /** Vivier : mois après le dernier contact. */
  poolMonths: z.coerce.number().int().min(1).max(60),
  /** Candidat retenu : mois après l'embauche avant anonymisation dans l'ATS. */
  hiredMonths: z.coerce.number().int().min(1).max(36),
  purgeMode: z.enum(PURGE_MODES),
  /** Délai interne de traitement d'une demande de droits. */
  requestDueDays: z.coerce.number().int().min(1).max(90),
  version: z.number().int().nonnegative(),
});
export type PrivacySettingsInput = z.infer<typeof privacySettingsSchema>;

export const RETENTION_TASK_KINDS = ['pool_expired', 'archive_expired', 'hired_expired'] as const;
export type RetentionTaskKind = (typeof RETENTION_TASK_KINDS)[number];
export const RETENTION_TASK_LABELS: Record<RetentionTaskKind, string> = {
  pool_expired: 'Fin de conservation en vivier',
  archive_expired: 'Fin de l’archivage probatoire',
  hired_expired: 'Fin de conservation après embauche',
};

export const PRIVACY_REQUEST_TYPES = ['access', 'rectification', 'erasure', 'restriction', 'opposition'] as const;
export type PrivacyRequestType = (typeof PRIVACY_REQUEST_TYPES)[number];
export const PRIVACY_REQUEST_TYPE_LABELS: Record<PrivacyRequestType, string> = {
  access: 'Accès',
  rectification: 'Rectification',
  erasure: 'Effacement',
  restriction: 'Limitation',
  opposition: 'Opposition',
};
export const PRIVACY_REQUEST_STATUSES = ['received', 'verified', 'completed', 'rejected'] as const;
export type PrivacyRequestStatus = (typeof PRIVACY_REQUEST_STATUSES)[number];
export const PRIVACY_REQUEST_STATUS_LABELS: Record<PrivacyRequestStatus, string> = {
  received: 'Reçue — identité à vérifier',
  verified: 'Identité vérifiée',
  completed: 'Traitée',
  rejected: 'Refusée',
};

export const createPrivacyRequestSchema = z.object({
  type: z.enum(PRIVACY_REQUEST_TYPES, { message: 'Type de demande requis' }),
  candidateId: z.uuid().nullable().default(null),
  requesterName: z.string().trim().min(1, 'Nom requis').max(200),
  requesterEmail: z.email('Email invalide').max(254),
  receivedAt: isoDate.optional(),
  details: z.string().trim().max(2000).optional(),
});
export type CreatePrivacyRequestInput = z.infer<typeof createPrivacyRequestSchema>;
export const verifyPrivacyRequestSchema = z.object({
  method: z.string().trim().min(3, 'Décrivez la vérification effectuée').max(500),
  candidateId: z.uuid().nullable().optional(),
});
/**
 * `anonymize` : effacement effectif ; `exception` : conservation documentée
 * (archive probatoire, litige…). Les autres types se clôturent avec une réponse.
 */
export const completePrivacyRequestSchema = z.object({
  outcome: z.enum(['anonymize', 'exception', 'done']),
  resolution: z.string().trim().min(3, 'Réponse apportée requise').max(2000),
  processorsNotified: z.boolean().default(false),
});
export const rejectPrivacyRequestSchema = z.object({ reason: z.string().trim().min(3, 'Motif requis').max(1000) });

export const legalHoldSchema = z.object({ reason: z.string().trim().min(3, 'Motif requis').max(500) });
export const archiveAccessSchema = z.object({ reason: z.string().trim().min(10, 'Motif de consultation requis (10 caractères minimum)').max(500) });
export const dismissRetentionTaskSchema = z.object({ reason: z.string().trim().min(3, 'Motif requis').max(500) });

/** Libellés lisibles des actions du journal d'audit. */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'tenant.created': 'Espace créé',
  'tenant.settings_updated': 'Paramètres modifiés',
  'member.invited': 'Membre invité',
  'member.invitation_resent': 'Invitation renvoyée',
  'member.invitation_revoked': 'Invitation révoquée',
  'member.enabled': 'Membre réactivé',
  'permission.denied': 'Accès refusé',
  'member.activated': 'Membre activé',
  'member.role_changed': 'Rôle modifié',
  'member.disabled': 'Membre désactivé',
  'job.created': 'Offre créée',
  'job.updated': 'Offre modifiée',
  'job.published': 'Offre publiée',
  'job.paused': 'Offre suspendue',
  'job.reopened': 'Offre rouverte',
  'job.team_member_added': 'Membre ajouté à l’équipe',
  'job.team_member_removed': 'Membre retiré de l’équipe',
  'scorecard_template.updated': 'Grille d’évaluation modifiée',
  'job.closed': 'Offre clôturée',
  'job.closure_reverted': 'Recrutement rouvert après clôture',
  'offer.created': 'Proposition d’embauche créée',
  'offer.updated': 'Proposition d’embauche modifiée (nouvelle version)',
  'offer.submitted': 'Proposition soumise à validation',
  'offer.approved': 'Proposition validée',
  'offer.changes_requested': 'Modifications demandées sur la proposition',
  'offer.sent': 'Proposition envoyée',
  'offer.accepted': 'Proposition acceptée',
  'offer.declined': 'Proposition refusée par le candidat',
  'offer.withdrawn': 'Proposition retirée',
  'offer.expired': 'Proposition expirée',
  'offer.document_downloaded': 'Document de proposition téléchargé',
  'candidate.created': 'Candidat créé',
  'candidate.updated': 'Candidat modifié',
  'candidate.merged': 'Profils fusionnés',
  'document.uploaded': 'Document ajouté',
  'document.rejected': 'Document refusé',
  'document.downloaded': 'Document téléchargé',
  'application.created': 'Candidature créée',
  'interview.scheduled': 'Entretien planifié',
  'interview.rescheduled': 'Entretien déplacé',
  'interview.cancelled': 'Entretien annulé',
  'scorecard.submitted': 'Évaluation soumise',
  'scorecard.reopened': 'Évaluation rouverte',
  'comment.created': 'Commentaire ajouté',
  'comment.updated': 'Commentaire modifié',
  'comment.deleted': 'Commentaire supprimé',
  'email_template.created': 'Modèle d’email créé',
  'email_template.updated': 'Modèle d’email modifié',
  'email.queued': 'Email candidat envoyé',
  'export.generated': 'Export généré',
  'export.downloaded': 'Export téléchargé',
  'automation_rule.created': 'Règle créée',
  'automation_rule.updated': 'Règle modifiée',
  'automation_rule.activated': 'Règle activée',
  'automation_rule.deactivated': 'Règle désactivée',
  'reminder_settings.updated': 'Rappels modifiés',
  'privacy_notice.published': 'Notice publiée',
  'privacy_settings.updated': 'Politique de conservation modifiée',
  'privacy.candidate_informed': 'Candidat informé',
  'privacy.legal_hold_set': 'Gel légal posé',
  'privacy.legal_hold_released': 'Gel légal levé',
  'privacy.request.created': 'Demande de droits reçue',
  'privacy.request.verified': 'Identité vérifiée',
  'privacy.request.completed': 'Demande traitée',
  'privacy.request.rejected': 'Demande refusée',
  'ai.settings.updated': 'Copilot : paramètres modifiés',
  'ai.notice.published': 'Copilot : mention IA publiée',
  'integration.connected': 'Intégration connectée',
  'integration.disconnected': 'Intégration déconnectée',
  'integration.settings_updated': 'Intégration : réglages modifiés',
  'integration.expired': 'Intégration : autorisation expirée',
  'integration.test_sent': 'Slack : notification de test',
  'ai.screening.requested': 'Copilot : analyse demandée',
  'ai.screening.completed': 'Copilot : analyse produite',
  'ai.screening.failed': 'Copilot : analyse en échec',
  'ai.output.blocked': 'Copilot : sortie bloquée (sécurité)',
  'ai.review.recorded': 'Copilot : observation revue',
  'ai.review.completed': 'Copilot : revue terminée',
  'ai.guide.generated': 'Copilot : guide d’entretien généré',
  'ai.guide.updated': 'Copilot : guide d’entretien modifié',
  'ai.guide.shared': 'Copilot : guide d’entretien partagé',
  'ai.rejection.drafted': 'Copilot : brouillon de refus préparé',
  'ai.rejection.reason_changed': 'Copilot : motif de refus modifié',
  'ai.rejection.updated': 'Copilot : brouillon de refus modifié',
  'ai.rejection.approved': 'Copilot : refus approuvé',
  'ai.rejection.sent': 'Copilot : refus envoyé',
  'ai.rejection.discarded': 'Copilot : brouillon abandonné',
  'privacy.access_export': 'Copie des données générée',
  'candidate.anonymized': 'Candidat anonymisé',
  'retention.job.executed': 'Tâche de conservation exécutée',
  'retention.task.dismissed': 'Échéance reportée',
  'archive.accessed': 'Archive consultée',
};
