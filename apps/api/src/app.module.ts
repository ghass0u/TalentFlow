import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditService } from './audit/audit.service';
import { AuthController, MeController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { PermissionGuard, SessionGuard } from './auth/guards';
import { SessionService } from './auth/session.service';
import { CsrfGuard } from './common/csrf.guard';
import { GlobalExceptionFilter } from './common/errors';
import { APP_CONFIG, loadConfig, type AppConfig } from './config/config';
import { DbService } from './db/db.service';
import { HealthController } from './health/health.controller';
import { MailerService } from './outbox/mailer.service';
import { OutboxProcessor } from './outbox/outbox.processor';
import { OutboxService } from './outbox/outbox.service';
import { InvitationsController } from './workspace/invitations.controller';
import { InvitationsService } from './workspace/invitations.service';
import { MembersController } from './workspace/members.controller';
import { MembersService } from './workspace/members.service';
import { TenantController } from './workspace/tenant.controller';
import { FileScanner } from './files/scanner.service';
import { FileStorage } from './files/storage.service';
import { RecruitingAccess } from './recruiting/access';
import { ApplicationFactory } from './recruiting/application-factory';
import { CandidatesService } from './recruiting/candidates.service';
import { CareersService } from './recruiting/careers.service';
import {
  ApplicationsController,
  CandidatesController,
  CareersController,
  JobsController,
  RecruitingRefsController,
} from './recruiting/controllers';
import { ApplicationsService } from './collaboration/applications.service';
import { CommentsService } from './collaboration/comments.service';
import {
  ApplicationCollaborationController,
  CommentsController,
  EmailTemplatesController,
  InterviewsController,
  JobTeamController,
  ScorecardsController,
} from './collaboration/controllers';
import { EmailsService } from './collaboration/emails.service';
import { InterviewsService } from './collaboration/interviews.service';
import { ScorecardsService } from './collaboration/scorecards.service';
import { TeamService } from './collaboration/team.service';
import { DocumentsService } from './recruiting/documents.service';
import { JobsService } from './recruiting/jobs.service';
import { PipelineService } from './recruiting/pipeline.service';
import { AnalyticsService } from './governance/analytics.service';
import { AnonymizationService } from './governance/anonymization.service';
import { AuditLogService } from './governance/audit-log.service';
import { AutomationsService } from './governance/automations.service';
import {
  AnalyticsController,
  AuditController,
  AutomationsController,
  ExportsController,
  NotificationsController,
  PrivacyController,
  PrivacyRequestsController,
} from './governance/controllers';
import { ExportsService } from './governance/exports.service';
import { NotificationsService } from './governance/notifications.service';
import { PrivacyRequestsService } from './governance/privacy-requests.service';
import { PrivacyService } from './governance/privacy.service';
import { RemindersService } from './governance/reminders.service';
import { RetentionService } from './governance/retention.service';
import { SchedulerService } from './governance/scheduler.service';
import {
  AiAnalysesController,
  AiSettingsController,
  ApplicationCopilotController,
  InterviewGuidesController,
  RejectionDraftsController,
} from './copilot/controllers';
import { CopilotService } from './copilot/copilot.service';
import { GuidesService } from './copilot/guides.service';
import { AI_PROVIDER, SimulatedProvider } from './copilot/provider';
import { RejectionsService } from './copilot/rejections.service';
import { CalendarSyncService } from './integrations/calendar-sync.service';
import { ConnectionsService } from './integrations/connections.service';
import { CalendarController, IntegrationsController, SimulatedProviderController, WebhooksController } from './integrations/controllers';
import { DistributionService } from './integrations/distribution.service';
import { ApplicationOffersController, JobClosureController, OffersController } from './offers/controllers';
import { ClosureService } from './offers/closure.service';
import { OffersService } from './offers/offers.service';
import { ProviderRegistry, SimulatedWorld } from './integrations/providers';
import { SlackService } from './integrations/slack.service';
import { TokenCipher } from './integrations/token-cipher';
import { WebhooksService } from './integrations/webhooks.service';

/** Socle partagé : configuration, base, audit, outbox, sessions. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    DbService,
    AuditService,
    OutboxService,
    MailerService,
    OutboxProcessor,
    SessionService,
  ],
  exports: [APP_CONFIG, DbService, AuditService, OutboxService, MailerService, OutboxProcessor, SessionService],
})
class CoreModule {}

@Module({
  imports: [
    CoreModule,
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => [{ name: 'auth', ttl: 60_000, limit: config.AUTH_RATE_LIMIT_PER_MINUTE }],
    }),
  ],
  controllers: [
    HealthController,
    AuthController,
    MeController,
    TenantController,
    MembersController,
    InvitationsController,
    JobsController,
    RecruitingRefsController,
    ApplicationsController,
    CandidatesController,
    CareersController,
    JobTeamController,
    ApplicationCollaborationController,
    CommentsController,
    InterviewsController,
    ScorecardsController,
    EmailTemplatesController,
    AnalyticsController,
    ExportsController,
    NotificationsController,
    AutomationsController,
    PrivacyRequestsController,
    PrivacyController,
    AuditController,
    AiSettingsController,
    ApplicationCopilotController,
    AiAnalysesController,
    InterviewGuidesController,
    RejectionDraftsController,
    IntegrationsController,
    ApplicationOffersController,
    OffersController,
    JobClosureController,
    SimulatedProviderController,
    CalendarController,
    WebhooksController,
  ],
  providers: [
    AuthService,
    MembersService,
    InvitationsService,
    FileStorage,
    FileScanner,
    RecruitingAccess,
    ApplicationFactory,
    DocumentsService,
    JobsService,
    PipelineService,
    TeamService,
    InterviewsService,
    ScorecardsService,
    CommentsService,
    EmailsService,
    ApplicationsService,
    CandidatesService,
    CareersService,
    NotificationsService,
    AnalyticsService,
    ExportsService,
    AutomationsService,
    RemindersService,
    AnonymizationService,
    PrivacyService,
    PrivacyRequestsService,
    RetentionService,
    AuditLogService,
    SchedulerService,
    // Fournisseur IA : simulé (aucun appel externe). Remplaçable sans changer les contrats.
    { provide: AI_PROVIDER, useClass: SimulatedProvider },
    CopilotService,
    GuidesService,
    RejectionsService,
    // Connecteurs : fournisseurs simulés (Google, Microsoft, Slack), derrière des contrats internes.
    TokenCipher,
    SimulatedWorld,
    ProviderRegistry,
    ConnectionsService,
    CalendarSyncService,
    SlackService,
    WebhooksService,
    DistributionService,
    OffersService,
    ClosureService,
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    // Ordre d'exécution : CSRF → session → permission.
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
  ],
})
export class AppModule {}
