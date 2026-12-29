import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import {
  analyticsQuerySchema,
  archiveAccessSchema,
  automationRuleSchema,
  completePrivacyRequestSchema,
  createExportSchema,
  createPrivacyRequestSchema,
  dismissRetentionTaskSchema,
  legalHoldSchema,
  privacySettingsSchema,
  publishNoticeSchema,
  rejectPrivacyRequestSchema,
  reminderSettingsSchema,
  updateAutomationRuleSchema,
  verifyPrivacyRequestSchema,
  type AnalyticsQuery,
  type AutomationRuleInput,
  type CreateExportInput,
  type CreatePrivacyRequestInput,
  type PrivacySettingsInput,
  type ReminderSettingsInput,
} from '@talentflow/shared';
import { z } from 'zod';
import { Auth, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { AnalyticsService } from './analytics.service';
import { AuditLogService, type AuditQuery } from './audit-log.service';
import { AutomationsService } from './automations.service';
import { ExportsService } from './exports.service';
import { NotificationsService } from './notifications.service';
import { PrivacyRequestsService } from './privacy-requests.service';
import { PrivacyService } from './privacy.service';
import { RetentionService } from './retention.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });

function attachment(res: Response, stream: NodeJS.ReadableStream, filename: string, type: string) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(stream as never, { type, disposition: `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` });
}

@Controller('v1/analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('dashboard')
  @RequirePermission('analytics.read')
  dashboard(@Auth() auth: AuthContext, @Query(new ZodPipe(analyticsQuerySchema)) q: AnalyticsQuery) {
    return this.analytics.dashboard(auth, q);
  }
}

@Controller('v1/exports')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Post()
  @RequirePermission('exports.create')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(createExportSchema)) body: CreateExportInput, @RequestId() rid: string | null) {
    return this.exports.create(auth, body, rid);
  }

  @Get()
  @RequirePermission('exports.create')
  list(@Auth() auth: AuthContext) {
    return this.exports.list(auth);
  }

  @Get(':id')
  @RequirePermission('exports.create')
  get(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.exports.get(auth, id);
  }

  @Get(':id/download')
  @RequirePermission('exports.create')
  async download(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    const file = await this.exports.open(auth, id, rid);
    return attachment(res, file.stream, file.filename, 'text/csv; charset=utf-8');
  }
}

/** Notifications : chacun ne voit que les siennes (pas de permission dédiée). */
@Controller('v1/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Query('unread') unread?: string, @Query('before') before?: string) {
    const date = before && !Number.isNaN(Date.parse(before)) ? before : undefined;
    return this.notifications.list(auth, { unreadOnly: unread === '1' || unread === 'true', before: date });
  }

  @Post('read-all')
  @HttpCode(204)
  async readAll(@Auth() auth: AuthContext) {
    await this.notifications.markAllRead(auth);
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    await this.notifications.markRead(auth, id);
  }
}

@Controller('v1/automations')
export class AutomationsController {
  constructor(private readonly automations: AutomationsService) {}

  @Get('rules')
  @RequirePermission('automations.manage')
  list(@Auth() auth: AuthContext) {
    return this.automations.list(auth);
  }

  @Post('rules')
  @RequirePermission('automations.manage')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(automationRuleSchema)) body: AutomationRuleInput, @RequestId() rid: string | null) {
    return this.automations.create(auth, body, rid);
  }

  @Patch('rules/:id')
  @RequirePermission('automations.manage')
  update(
    @Auth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateAutomationRuleSchema)) body: AutomationRuleInput & { version: number },
    @RequestId() rid: string | null,
  ) {
    return this.automations.update(auth, id, body, rid);
  }

  @Post('rules/:id/activate')
  @RequirePermission('automations.manage')
  activate(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null) {
    return this.automations.activate(auth, id, rid);
  }

  @Post('rules/:id/deactivate')
  @RequirePermission('automations.manage')
  deactivate(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null) {
    return this.automations.deactivate(auth, id, rid);
  }

  @Get('rules/:id/runs')
  @RequirePermission('automations.manage')
  runs(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.automations.runs(auth, id);
  }

  @Get('reminders')
  @RequirePermission('automations.manage')
  reminders(@Auth() auth: AuthContext) {
    return this.automations.reminderSettings(auth);
  }

  @Put('reminders')
  @RequirePermission('automations.manage')
  updateReminders(@Auth() auth: AuthContext, @Body(new ZodPipe(reminderSettingsSchema)) body: ReminderSettingsInput, @RequestId() rid: string | null) {
    return this.automations.updateReminderSettings(auth, body, rid);
  }
}

@Controller('v1/privacy')
export class PrivacyController {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly retention: RetentionService,
  ) {}

  @Get('overview')
  @RequirePermission('privacy.read')
  overview(@Auth() auth: AuthContext) {
    return this.privacy.overview(auth);
  }

  @Get('notice')
  @RequirePermission('privacy.read')
  notice(@Auth() auth: AuthContext) {
    return this.privacy.notice(auth);
  }

  @Post('notice')
  @RequirePermission('privacy.manage')
  publish(@Auth() auth: AuthContext, @Body(new ZodPipe(publishNoticeSchema)) body: { body: string }, @RequestId() rid: string | null) {
    return this.privacy.publishNotice(auth, body.body, rid);
  }

  @Get('settings')
  @RequirePermission('privacy.read')
  settings(@Auth() auth: AuthContext) {
    return this.privacy.settings(auth);
  }

  @Put('settings')
  @RequirePermission('privacy.manage')
  updateSettings(@Auth() auth: AuthContext, @Body(new ZodPipe(privacySettingsSchema)) body: PrivacySettingsInput, @RequestId() rid: string | null) {
    return this.privacy.updateSettings(auth, body, rid);
  }

  /** Lancement manuel du traitement de conservation (sinon quotidien). */
  @Post('retention/run')
  @RequirePermission('privacy.manage')
  run(@Auth() auth: AuthContext) {
    return this.retention.run(auth.tenantId, auth.userId);
  }

  @Get('tasks')
  @RequirePermission('privacy.manage')
  tasks(@Auth() auth: AuthContext) {
    return this.privacy.tasks(auth);
  }

  @Post('tasks/:id/anonymize')
  @HttpCode(204)
  @RequirePermission('privacy.manage')
  async resolveTask(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null) {
    await this.privacy.resolveTask(auth, id, rid);
  }

  @Post('tasks/:id/dismiss')
  @HttpCode(204)
  @RequirePermission('privacy.manage')
  async dismissTask(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(dismissRetentionTaskSchema)) body: { reason: string }, @RequestId() rid: string | null) {
    await this.privacy.dismissTask(auth, id, body.reason, rid);
  }

  @Get('candidates/:candidateId')
  @RequirePermission('privacy.read')
  candidate(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string) {
    return this.privacy.candidatePrivacy(auth, candidateId);
  }

  @Post('candidates/:candidateId/inform')
  @RequirePermission('privacy.read')
  inform(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @RequestId() rid: string | null) {
    return this.privacy.inform(auth, candidateId, rid);
  }

  @Put('candidates/:candidateId/legal-hold')
  @RequirePermission('privacy.manage')
  hold(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @Body(new ZodPipe(legalHoldSchema)) body: { reason: string }, @RequestId() rid: string | null) {
    return this.privacy.setLegalHold(auth, candidateId, body.reason, rid);
  }

  @Post('candidates/:candidateId/legal-hold/release')
  @RequirePermission('privacy.manage')
  release(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @RequestId() rid: string | null) {
    return this.privacy.releaseLegalHold(auth, candidateId, rid);
  }

  @Get('archive')
  @RequirePermission('privacy.manage')
  archive(@Auth() auth: AuthContext, @Query('q') q?: string) {
    return this.privacy.searchArchive(auth, q);
  }

  /** POST : la consultation exige un motif, qui est tracé. */
  @Post('archive/:candidateId/open')
  @RequirePermission('privacy.manage')
  openArchive(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @Body(new ZodPipe(archiveAccessSchema)) body: { reason: string }, @RequestId() rid: string | null) {
    return this.privacy.openArchive(auth, candidateId, body.reason, rid);
  }
}

@Controller('v1/privacy/requests')
export class PrivacyRequestsController {
  constructor(private readonly requests: PrivacyRequestsService) {}

  @Get()
  @RequirePermission('privacy.read')
  list(@Auth() auth: AuthContext, @Query('status') status?: string) {
    return this.requests.list(auth, status === 'open' || status === 'closed' ? status : undefined);
  }

  @Post()
  @RequirePermission('privacy.requests.create')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(createPrivacyRequestSchema)) body: CreatePrivacyRequestInput, @RequestId() rid: string | null) {
    return this.requests.create(auth, body, rid);
  }

  @Get(':id')
  @RequirePermission('privacy.read')
  get(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.requests.get(auth, id);
  }

  @Post(':id/verify')
  @RequirePermission('privacy.manage')
  verify(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(verifyPrivacyRequestSchema)) body: z.infer<typeof verifyPrivacyRequestSchema>, @RequestId() rid: string | null) {
    return this.requests.verify(auth, id, body, rid);
  }

  @Post(':id/complete')
  @RequirePermission('privacy.manage')
  complete(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(completePrivacyRequestSchema)) body: z.infer<typeof completePrivacyRequestSchema>, @RequestId() rid: string | null) {
    return this.requests.complete(auth, id, body, rid);
  }

  @Post(':id/reject')
  @RequirePermission('privacy.manage')
  reject(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(rejectPrivacyRequestSchema)) body: { reason: string }, @RequestId() rid: string | null) {
    return this.requests.reject(auth, id, body.reason, rid);
  }

  @Get(':id/access-export')
  @RequirePermission('privacy.manage')
  async accessExport(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null, @Res({ passthrough: true }) res: Response) {
    const file = await this.requests.openAccessExport(auth, id, rid);
    return attachment(res, file.stream, file.filename, 'application/json; charset=utf-8');
  }
}

const auditQuerySchema = z.object({
  action: z.string().max(100).optional(),
  actorId: z.uuid().optional(),
  resourceType: z.string().max(100).optional(),
  resourceId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  cursor: z.string().max(200).optional(),
});

@Controller('v1/audit-events')
export class AuditController {
  constructor(private readonly audit: AuditLogService) {}

  @Get()
  @RequirePermission('audit.read')
  list(@Auth() auth: AuthContext, @Query(new ZodPipe(auditQuerySchema)) q: AuditQuery) {
    return this.audit.list(auth, q);
  }
}
