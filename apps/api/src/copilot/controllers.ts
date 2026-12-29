import { Body, Controller, Get, Headers, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  aiReviewSchema,
  aiSettingsSchema,
  approveRejectionDraftSchema,
  changeDraftReasonSchema,
  completeAiReviewSchema,
  createRejectionDraftSchema,
  generateGuideSchema,
  sendRejectionDraftSchema,
  shareGuideSchema,
  updateGuideSchema,
  updateRejectionDraftSchema,
  type AiReviewInput,
  type AiSettingsInput,
  type ChangeDraftReasonInput,
  type CreateRejectionDraftInput,
  type GenerateGuideInput,
  type UpdateGuideInput,
  type UpdateRejectionDraftInput,
} from '@talentflow/shared';
import { z } from 'zod';
import { Auth, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { AuditLogService } from '../governance/audit-log.service';
import { CopilotService } from './copilot.service';
import { GuidesService } from './guides.service';
import { RejectionsService } from './rejections.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });
const idempotency = (value: string | undefined) => (value && /^[\w-]{8,100}$/.test(value) ? value : undefined);
const versionSchema = z.object({ expectedVersion: z.number().int().nonnegative() });

@Controller('v1/ai')
export class AiSettingsController {
  constructor(
    private readonly copilot: CopilotService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** Lecture ouverte aux rôles du recrutement : l'interface en a besoin pour s'adapter. */
  @Get('settings')
  @RequirePermission('ai.guides.read')
  settings(@Auth() auth: AuthContext) {
    return this.copilot.settings(auth);
  }

  @Put('settings')
  @RequirePermission('ai.settings.manage')
  update(@Auth() auth: AuthContext, @Body(new ZodPipe(aiSettingsSchema)) body: AiSettingsInput, @RequestId() rid: string | null) {
    return this.copilot.updateSettings(auth, body, rid);
  }

  @Post('settings/notice')
  @HttpCode(200)
  @RequirePermission('ai.settings.manage')
  publishNotice(@Auth() auth: AuthContext, @RequestId() rid: string | null) {
    return this.copilot.publishAiNotice(auth, rid);
  }

  /** Journal des traitements IA (US-AI-06.2) : métadonnées seulement, aucun contenu de CV. */
  @Get('audit-events')
  @RequirePermission('ai.audit.read')
  audit(@Auth() auth: AuthContext, @Query('cursor') cursor?: string, @Query('action') action?: string) {
    return this.auditLog.list(auth, { actionPrefix: 'ai.', action: action?.startsWith('ai.') ? action : undefined, cursor });
  }
}

@Controller('v1/applications/:applicationId/ai')
export class ApplicationCopilotController {
  constructor(
    private readonly copilot: CopilotService,
    private readonly guides: GuidesService,
    private readonly rejections: RejectionsService,
  ) {}

  @Get()
  @RequirePermission('ai.screening.run')
  get(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string) {
    return this.copilot.forApplication(auth, id);
  }

  @Post('screening-runs')
  @HttpCode(202)
  @RequirePermission('ai.screening.run')
  run(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string, @RequestId() rid: string | null) {
    return this.copilot.requestScreening(auth, id, rid);
  }

  @Get('interview-guides')
  @RequirePermission('ai.guides.manage')
  listGuides(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string) {
    return this.guides.listForApplication(auth, id);
  }

  @Post('interview-guides')
  @RequirePermission('ai.guides.manage')
  generateGuide(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string, @Body(new ZodPipe(generateGuideSchema)) body: GenerateGuideInput, @RequestId() rid: string | null) {
    return this.guides.generate(auth, id, body, rid);
  }

  @Get('rejection-drafts')
  @RequirePermission('ai.rejections.manage')
  listDrafts(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string) {
    return this.rejections.list(auth, id);
  }

  @Post('rejection-drafts')
  @RequirePermission('ai.rejections.manage')
  createDraft(
    @Auth() auth: AuthContext,
    @Param('applicationId', uuid) id: string,
    @Body(new ZodPipe(createRejectionDraftSchema)) body: CreateRejectionDraftInput,
    @RequestId() rid: string | null,
  ) {
    return this.rejections.create(auth, id, body, rid);
  }
}

@Controller('v1/ai-analyses')
export class AiAnalysesController {
  constructor(private readonly copilot: CopilotService) {}

  @Get(':id')
  @RequirePermission('ai.screening.run')
  get(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.copilot.getRun(auth, id);
  }

  @Post(':id/reviews')
  @HttpCode(200)
  @RequirePermission('ai.screening.review')
  review(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(aiReviewSchema)) body: AiReviewInput, @RequestId() rid: string | null) {
    return this.copilot.review(auth, id, body, rid);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('ai.screening.review')
  complete(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(completeAiReviewSchema)) _body: unknown, @RequestId() rid: string | null) {
    return this.copilot.completeReview(auth, id, rid);
  }
}

@Controller('v1')
export class InterviewGuidesController {
  constructor(
    private readonly guides: GuidesService,
    private readonly copilot: CopilotService,
  ) {}

  @Get('interview-guides/:id')
  @RequirePermission('ai.guides.read')
  get(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.guides.get(auth, id);
  }

  @Get('interview-guides/:id/versions/:version')
  @RequirePermission('ai.guides.read')
  version(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.guides.version(auth, id, version);
  }

  /** Équipe de l'offre, ou participant de l'entretien auquel le guide est partagé. */
  @Patch('interview-guides/:id')
  @RequirePermission('ai.guides.read')
  update(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(updateGuideSchema)) body: UpdateGuideInput, @RequestId() rid: string | null) {
    return this.guides.update(auth, id, body, rid);
  }

  @Post('interview-guides/:id/share')
  @HttpCode(200)
  @RequirePermission('ai.guides.manage')
  share(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(shareGuideSchema)) body: { expectedVersion: number; interviewId: string }, @RequestId() rid: string | null) {
    return this.guides.share(auth, id, body, rid);
  }

  @Get('interviews/:id/guide')
  @RequirePermission('ai.guides.read')
  async forInterview(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return { guide: await this.guides.forInterview(auth, id) };
  }

  @Get('jobs/:id/ai-summary')
  @RequirePermission('ai.screening.run')
  summary(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.copilot.pipelineSummary(auth, id);
  }
}

@Controller('v1/rejection-drafts')
export class RejectionDraftsController {
  constructor(private readonly rejections: RejectionsService) {}

  @Get(':id')
  @RequirePermission('ai.rejections.manage')
  get(@Auth() auth: AuthContext, @Param('id', uuid) id: string) {
    return this.rejections.get(auth, id);
  }

  @Patch(':id')
  @RequirePermission('ai.rejections.manage')
  update(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(updateRejectionDraftSchema)) body: UpdateRejectionDraftInput, @RequestId() rid: string | null) {
    return this.rejections.update(auth, id, body, rid);
  }

  @Put(':id/reason')
  @RequirePermission('ai.rejections.manage')
  reason(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(changeDraftReasonSchema)) body: ChangeDraftReasonInput, @RequestId() rid: string | null) {
    return this.rejections.changeReason(auth, id, body, rid);
  }

  @Post(':id/regenerate')
  @HttpCode(200)
  @RequirePermission('ai.rejections.manage')
  regenerate(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(versionSchema)) body: { expectedVersion: number }, @RequestId() rid: string | null) {
    return this.rejections.regenerate(auth, id, body.expectedVersion, rid);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('ai.rejections.manage')
  approve(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @Body(new ZodPipe(approveRejectionDraftSchema)) body: { expectedVersion: number; reinforcedReview?: boolean }, @RequestId() rid: string | null) {
    return this.rejections.approve(auth, id, body, rid);
  }

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission('ai.rejections.manage')
  send(
    @Auth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(sendRejectionDraftSchema)) body: { expectedVersion: number },
    @Headers('idempotency-key') key: string | undefined,
    @RequestId() rid: string | null,
  ) {
    return this.rejections.send(auth, id, body.expectedVersion, idempotency(key), rid);
  }

  @Post(':id/discard')
  @HttpCode(200)
  @RequirePermission('ai.rejections.manage')
  discard(@Auth() auth: AuthContext, @Param('id', uuid) id: string, @RequestId() rid: string | null) {
    return this.rejections.discard(auth, id, rid);
  }
}
