import { z } from 'zod';

// ─── Connecteurs (Lot 4, EP-12) ────────────────────────────────────────────────

export const CALENDAR_PROVIDERS = ['google_calendar', 'microsoft_calendar'] as const;
export type CalendarProviderKey = (typeof CALENDAR_PROVIDERS)[number];
export const INTEGRATION_PROVIDERS = [...CALENDAR_PROVIDERS, 'slack'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];
export type IntegrationKind = 'calendar' | 'chat';

/** Droits demandés au fournisseur : le minimum nécessaire, chacun justifié (US-12.1). */
export const PROVIDER_INFO: Record<
  IntegrationProvider,
  { label: string; kind: IntegrationKind; scopes: { scope: string; purpose: string }[] }
> = {
  google_calendar: {
    label: 'Google Agenda',
    kind: 'calendar',
    scopes: [
      { scope: 'openid email', purpose: 'Afficher le compte connecté.' },
      {
        scope: 'https://www.googleapis.com/auth/calendar.events.owned',
        purpose: 'Créer, modifier et supprimer les entretiens dans vos agendas. Pas d’accès aux agendas partagés avec vous.',
      },
      { scope: 'https://www.googleapis.com/auth/calendar.freebusy', purpose: 'Voir vos plages occupées, sans leur titre ni leur contenu.' },
    ],
  },
  microsoft_calendar: {
    label: 'Microsoft 365',
    kind: 'calendar',
    scopes: [
      { scope: 'User.Read', purpose: 'Afficher le compte connecté.' },
      { scope: 'Calendars.ReadWrite', purpose: 'Créer, modifier et supprimer les entretiens, et lire vos plages occupées (permission déléguée).' },
      { scope: 'offline_access', purpose: 'Garder la synchronisation active sans vous reconnecter à chaque fois.' },
    ],
  },
  slack: {
    label: 'Slack',
    kind: 'chat',
    scopes: [
      { scope: 'chat:write', purpose: 'Publier les notifications dans le canal choisi.' },
      { scope: 'channels:read', purpose: 'Lister les canaux publics pour que vous choisissiez le canal.' },
    ],
  },
};

export const CONNECTION_STATUSES = ['active', 'expired', 'error', 'revoked'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];
export const CONNECTION_STATUS_LABELS: Record<ConnectionStatus, string> = {
  active: 'Connecté',
  expired: 'À reconnecter',
  error: 'Action requise',
  revoked: 'Déconnecté',
};

/** États de synchronisation d'un entretien (PRD §5.5). */
export const SYNC_STATUSES = ['pending', 'synced', 'retrying', 'failed', 'revoked', 'removed'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];
export const SYNC_STATUS_LABELS: Record<SyncStatus, string> = {
  pending: 'En attente',
  synced: 'Dans l’agenda',
  retrying: 'Nouvelle tentative',
  failed: 'À resynchroniser',
  revoked: 'Agenda déconnecté',
  removed: 'Retiré de l’agenda',
};

/** Erreurs normalisées des fournisseurs : jamais de jeton ni de contenu. */
export const PROVIDER_ERROR_MESSAGES: Record<string, string> = {
  rate_limited: 'Le fournisseur limite temporairement les requêtes. Une nouvelle tentative est prévue.',
  unavailable: 'Le fournisseur est momentanément indisponible. Une nouvelle tentative est prévue.',
  invalid_grant: 'L’autorisation a expiré ou a été retirée chez le fournisseur. Reconnectez le compte.',
  not_found: 'L’élément n’existe plus chez le fournisseur.',
  channel_not_found: 'Le canal Slack n’existe plus ou l’application n’y a pas accès. Choisissez un autre canal.',
  token_revoked: 'L’application a été désinstallée de Slack. Reconnectez Slack.',
  max_attempts: 'La synchronisation a échoué après plusieurs tentatives.',
  access_denied: 'Vous avez refusé l’autorisation chez le fournisseur.',
  unknown: 'Erreur inattendue du fournisseur.',
};

export const SLACK_EVENTS = ['interview_tomorrow', 'scorecard_overdue', 'application_received'] as const;
export type SlackEvent = (typeof SLACK_EVENTS)[number];
export const SLACK_EVENT_LABELS: Record<SlackEvent, { label: string; example: string }> = {
  interview_tomorrow: { label: 'Entretien prévu demain', example: 'Un entretien est prévu demain pour l’offre « Développeur·se Full-stack ».' },
  scorecard_overdue: { label: 'Évaluation en retard', example: 'Une évaluation est attendue depuis plus de 24 h pour l’offre « Développeur·se Full-stack ».' },
  application_received: { label: 'Nouvelle candidature', example: 'Nouvelle candidature reçue pour l’offre « Développeur·se Full-stack ».' },
};
export const SLACK_DELIVERY_STATUSES = ['queued', 'sent', 'failed'] as const;
export type SlackDeliveryStatus = (typeof SLACK_DELIVERY_STATUSES)[number];
export const SLACK_DELIVERY_STATUS_LABELS: Record<SlackDeliveryStatus, string> = { queued: 'En cours', sent: 'Envoyé', failed: 'Échec' };

export const calendarSettingsSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  syncEnabled: z.boolean(),
  calendarId: z.string().trim().min(1).max(200),
});
export type CalendarSettingsInput = z.infer<typeof calendarSettingsSchema>;

export const slackSettingsSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  channelId: z.string().trim().min(1).max(100).nullable(),
  events: z.array(z.enum(SLACK_EVENTS)).max(SLACK_EVENTS.length),
});
export type SlackSettingsInput = z.infer<typeof slackSettingsSchema>;

/** Page d'autorisation du fournisseur simulé (remplace l'écran Google, Microsoft ou Slack). */
export const simulatedAuthorizeSchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS),
  state: z.string().min(16).max(200),
  redirectUri: z.string().max(500),
  scope: z.string().max(1000),
  codeChallenge: z.string().min(43).max(128),
  decision: z.enum(['approve', 'deny']),
  account: z.string().trim().min(1).max(200),
});
export type SimulatedAuthorizeInput = z.infer<typeof simulatedAuthorizeSchema>;

/** Pannes simulables, pour tester la résilience sans fournisseur réel. */
export const SIMULATED_FAULTS = ['none', 'rate_limited', 'unavailable', 'invalid_grant', 'channel_not_found', 'token_revoked'] as const;
export type SimulatedFault = (typeof SIMULATED_FAULTS)[number];
export const SIMULATED_FAULT_LABELS: Record<SimulatedFault, string> = {
  none: 'Aucune panne',
  rate_limited: 'Limite de débit (2 requêtes refusées)',
  unavailable: 'Fournisseur indisponible (2 requêtes refusées)',
  invalid_grant: 'Autorisation retirée chez le fournisseur',
  channel_not_found: 'Canal supprimé (Slack)',
  token_revoked: 'Application désinstallée (Slack)',
};
export const simulatedFaultSchema = z.object({ fault: z.enum(SIMULATED_FAULTS) });

// ─── Suivi de livraison des emails (webhook signé) ─────────────────────────────

export const emailWebhookSchema = z.object({
  id: z.string().min(8).max(100),
  type: z.enum(['delivered', 'bounced']),
  providerId: z.string().min(1).max(300),
  occurredAt: z.iso.datetime(),
  reason: z.string().max(200).optional(),
});
export type EmailWebhookInput = z.infer<typeof emailWebhookSchema>;

// ─── Diffusion des offres (stratégie LinkedIn compatible, sans API partenaire) ──

/** Canaux de diffusion suivis par lien : le paramètre `canal` de l'URL publique fixe la source. */
export const DIFFUSION_CHANNELS = ['linkedin', 'job_board', 'school'] as const;
export type DiffusionChannel = (typeof DIFFUSION_CHANNELS)[number];
export const DIFFUSION_CHANNEL_INFO: Record<DiffusionChannel, { label: string; sourceKey: string; hint: string }> = {
  linkedin: {
    label: 'LinkedIn',
    sourceKey: 'linkedin_post',
    hint: 'À coller dans une publication ou une offre LinkedIn. La candidature se fait sur votre page carrière : aucune donnée n’est récupérée sur LinkedIn.',
  },
  job_board: { label: 'Job boards', sourceKey: 'job_board', hint: 'Pour les sites d’emploi qui acceptent un lien de candidature ou le flux des offres.' },
  school: { label: 'Écoles et événements', sourceKey: 'event', hint: 'Pour les forums, écoles et salons.' },
};
