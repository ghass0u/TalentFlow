import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  calendarSettingsSchema,
  INTEGRATION_PROVIDERS,
  simulatedAuthorizeSchema,
  simulatedFaultSchema,
  slackSettingsSchema,
  type CalendarIntegrationDto,
  type CalendarSettingsInput,
  type IntegrationProvider,
  type SimulatedAuthorizeInput,
  type SimulatedFault,
  type SlackSettingsInput,
} from '@talentflow/shared';
import { z } from 'zod';
import { Auth, Public, RequestId, RequirePermission, SkipCsrf } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { can } from '@talentflow/shared';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { CalendarSyncService } from './calendar-sync.service';
import { ConnectionsService } from './connections.service';
import { DistributionService } from './distribution.service';
import { ProviderRegistry } from './providers';
import { SlackService } from './slack.service';
import { WebhooksService } from './webhooks.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });
const providerOf = (value: string): IntegrationProvider => {
  if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(value)) throw Errors.notFound();
  return value as IntegrationProvider;
};
const busyQuery = z.object({
  userIds: z.string().max(2000).transform((s) => s.split(',').filter((x) => z.uuid().safeParse(x).success)),
  from: z.iso.datetime().transform((s) => new Date(s)),
  to: z.iso.datetime().transform((s) => new Date(s)),
});

@Controller('v1/integrations')
export class IntegrationsController {
  constructor(
    private readonly connections: ConnectionsService,
    private readonly sync: CalendarSyncService,
    private readonly slack: SlackService,
    private readonly providers: ProviderRegistry,
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Agenda de l'utilisateur connecté (chaque membre gère le sien). */
  @Get('calendar')
  @RequirePermission('integrations.calendar.manage')
  async calendar(@Auth() auth: AuthContext): Promise<CalendarIntegrationDto> {
    let conn = await this.db.withTenant(auth.tenantId, (tx) => this.connections.calendarConnection(tx, auth.userId));
    let calendars: { id: string; name: string }[] = [];
    if (conn?.status === 'active') {
      const provider = this.providers.calendars[conn.provider as 'google_calendar' | 'microsoft_calendar'];
      calendars = await this.connections.withAccess(auth.tenantId, conn.id, (t) => provider.listCalendars(t), { probe: true }).catch(() => []);
      conn = await this.db.withTenant(auth.tenantId, (tx) => this.connections.calendarConnection(tx, auth.userId));
    }
    const counts = await this.sync.counts(auth.tenantId, auth.userId);
    const settings = (conn?.settings ?? {}) as { syncEnabled?: boolean; calendarId?: string };
    return {
      connection: conn
        ? { ...this.connections.dto(conn, await this.connections.simulatedFault(conn)), syncEnabled: settings.syncEnabled !== false, calendarId: settings.calendarId ?? null }
        : null,
      calendars,
      ...counts,
      simulated: true,
    };
  }

  @Put('calendar/:id/settings')
  @RequirePermission('integrations.calendar.manage')
  async calendarSettings(
    @Auth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(calendarSettingsSchema)) body: CalendarSettingsInput,
    @RequestId() rid: string | null,
  ) {
    await this.connections.updateCalendarSettings(auth, id, body, rid);
    return this.calendar(auth);
  }

  @Get('slack')
  @RequirePermission('integrations.slack.manage')
  slackOverview(@Auth() auth: AuthContext) {
    return this.slack.overview(auth);
  }

  @Put('slack/settings')
  @RequirePermission('integrations.slack.manage')
  slackSettings(@Auth() auth: AuthContext, @Body(new ZodPipe(slackSettingsSchema)) body: SlackSettingsInput, @RequestId() rid: string | null) {
    return this.slack.updateSettings(auth, body, rid);
  }

  @Post('slack/test')
  @HttpCode(200)
  @RequirePermission('integrations.slack.manage')
  slackTest(@Auth() auth: AuthContext, @RequestId() rid: string | null) {
    return this.slack.test(auth, rid);
  }

  /** Démarre OAuth : l'agenda pour chacun, Slack pour l'Admin. */
  @Post(':provider/connect')
  @HttpCode(200)
  @RequirePermission('integrations.calendar.manage')
  connect(@Auth() auth: AuthContext, @Param('provider') provider: string) {
    const p = providerOf(provider);
    if (p === 'slack' && !can(auth.role, 'integrations.slack.manage')) throw Errors.forbidden();
    return this.connections.connect(auth, p);
  }

  /** Retour du fournisseur : redirige vers les paramètres avec un statut explicite. */
  @Get(':provider/callback')
  @RequirePermission('integrations.calendar.manage')
  async callback(
    @Auth() auth: AuthContext,
    @Param('provider') provider: string,
    @Query() query: Record<string, string | undefined>,
    @RequestId() rid: string | null,
    @Res() res: Response,
  ) {
    const p = providerOf(provider);
    const result =
      p === 'slack' && !can(auth.role, 'integrations.slack.manage')
        ? { provider: p, result: 'error' as const, code: 'FORBIDDEN' }
        : await this.connections.callback(auth, p, { code: query.code, state: query.state, error: query.error }, rid);
    const url = new URL(`${this.config.WEB_ORIGIN}/app/settings/integrations`);
    url.searchParams.set('provider', result.provider);
    url.searchParams.set('result', result.result);
    if (result.code) url.searchParams.set('code', result.code);
    res.redirect(302, url.toString());
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('integrations.calendar.manage')
  async disconnect(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null) {
    await this.connections.disconnect(auth, id, rid);
  }

  /** Fournisseur simulé uniquement : provoquer une panne pour tester la résilience. */
  @Post(':id/simulated-fault')
  @HttpCode(204)
  @RequirePermission('integrations.calendar.manage')
  async fault(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(simulatedFaultSchema)) body: { fault: SimulatedFault }) {
    await this.connections.setSimulatedFault(auth, id, body.fault);
  }
}

/** Écran d'autorisation du fournisseur simulé (joue le rôle de Google, Microsoft ou Slack). */
@Controller('v1/simulated-provider')
export class SimulatedProviderController {
  constructor(private readonly connections: ConnectionsService) {}

  @Post('authorize')
  @HttpCode(200)
  @RequirePermission('integrations.calendar.manage')
  authorize(@Body(new ZodPipe(simulatedAuthorizeSchema)) body: SimulatedAuthorizeInput) {
    return this.connections.simulatedAuthorize(body);
  }
}

@Controller('v1')
export class CalendarController {
  constructor(
    private readonly sync: CalendarSyncService,
    private readonly distribution: DistributionService,
  ) {}

  @Get('interviews/:id/calendar-sync')
  @RequirePermission('interviews.read')
  statuses(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.sync.statuses(auth, id);
  }

  @Post('interviews/:id/calendar-sync/resync')
  @HttpCode(200)
  @RequirePermission('integrations.calendar.manage')
  resync(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.sync.resync(auth, id);
  }

  /** Plages occupées des participants pressentis, pour planifier (US-12.1 « disponibilités autorisées »). */
  @Get('calendar/busy')
  @RequirePermission('interviews.manage')
  busy(@Auth() auth: AuthContext, @Query(new ZodPipe(busyQuery)) q: z.output<typeof busyQuery>) {
    return this.sync.busy(auth, q.userIds, q.from, q.to);
  }

  @Get('jobs/:id/distribution')
  @RequirePermission('jobs.read')
  jobDistribution(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.distribution.forJob(auth, id);
  }
}

@Controller('v1/webhooks')
@Public()
@SkipCsrf()
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  /** Suivi de livraison des emails : signé (HMAC), anti-rejeu, dédupliqué. */
  @Post('email')
  @HttpCode(200)
  email(@Req() req: RawBodyRequest<Request>, @Headers('x-talentflow-signature') signature: string | undefined) {
    return this.webhooks.email(req.rawBody, signature);
  }
}
