import type {
  CalendarProviderKey,
  ConnectionStatus,
  DiffusionChannel,
  IntegrationProvider,
  SimulatedFault,
  SlackDeliveryStatus,
  SlackEvent,
  SyncStatus,
} from './integrations';

export interface ProviderErrorDto {
  code: string;
  message: string;
  at: string;
}

export interface IntegrationConnectionDto {
  id: string;
  provider: IntegrationProvider;
  status: ConnectionStatus;
  /** Compte chez le fournisseur (adresse ou espace de travail). */
  account: string | null;
  scopes: { scope: string; purpose: string }[];
  connectedAt: string;
  lastSyncAt: string | null;
  lastError: ProviderErrorDto | null;
  version: number;
  /** Fournisseur simulé : panne active, pour les tests de résilience. */
  simulatedFault: SimulatedFault;
}

export interface CalendarIntegrationDto {
  connection: (IntegrationConnectionDto & { syncEnabled: boolean; calendarId: string | null }) | null;
  calendars: { id: string; name: string }[];
  /** Synchronisations en échec ou en attente pour cet utilisateur. */
  pending: number;
  failed: number;
  simulated: true;
}

export interface SlackIntegrationDto {
  connection: (IntegrationConnectionDto & { channelId: string | null; channelName: string | null; events: SlackEvent[] }) | null;
  channels: { id: string; name: string }[];
  deliveries: {
    id: string;
    event: SlackEvent | 'test';
    status: SlackDeliveryStatus;
    text: string;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: string;
    sentAt: string | null;
  }[];
  simulated: true;
}

export interface InterviewCalendarSyncDto {
  userId: string;
  name: string;
  provider: CalendarProviderKey | null;
  /** null : la personne n'a pas connecté d'agenda (elle reçoit l'invitation .ics). */
  status: SyncStatus | null;
  error: ProviderErrorDto | null;
  syncedAt: string | null;
  canResync: boolean;
}

export interface BusyDto {
  userId: string;
  name: string;
  connected: boolean;
  /** Plages occupées, sans titre ni détail. */
  busy: { start: string; end: string }[];
  error: string | null;
}

export interface JobDistributionDto {
  links: { channel: DiffusionChannel | 'direct'; label: string; url: string; hint: string; applications: number }[];
  feedUrl: string;
  published: boolean;
}
