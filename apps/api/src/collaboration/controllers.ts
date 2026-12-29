import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import {
  addTeamMemberSchema,
  cancelInterviewSchema,
  composeEmailSchema,
  conflictCheckSchema,
  createCommentSchema,
  emailTemplateSchema,
  reopenScorecardSchema,
  rescheduleInterviewSchema,
  saveScorecardSchema,
  scheduleInterviewSchema,
  updateCommentSchema,
  updateEmailTemplateSchema,
  updateScorecardTemplateSchema,
  type ComposeEmailInput,
  type CreateCommentInput,
  type EmailTemplateInput,
  type RescheduleInterviewInput,
  type SaveScorecardInput,
  type ScheduleInterviewInput,
  type UpdateScorecardTemplateInput,
} from '@talentflow/shared';
import { z } from 'zod';
import { Auth, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { parseLimit } from '../recruiting/pagination';
import { ApplicationsService } from './applications.service';
import { CommentsService } from './comments.service';
import { EmailsService } from './emails.service';
import { InterviewsService } from './interviews.service';
import { ScorecardsService } from './scorecards.service';
import { TeamService } from './team.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });
const idempotency = (value: string | undefined) => (value && /^[\w-]{8,100}$/.test(value) ? value : undefined);

function download(res: Response, doc: { stream: NodeJS.ReadableStream; filename: string; mimeType: string; size: number }) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return new StreamableFile(doc.stream as never, {
    type: doc.mimeType,
    length: doc.size,
    disposition: `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
  });
}

@Controller('v1/jobs/:jobId')
export class JobTeamController {
  constructor(private readonly team: TeamService) {}

  @Get('team')
  @RequirePermission('jobs.read')
  list(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string) {
    return this.team.list(auth, jobId);
  }

  @Post('team')
  @HttpCode(200)
  @RequirePermission('jobs.team.manage')
  add(
    @Auth() auth: AuthContext,
    @Param('jobId', uuid) jobId: string,
    @Body(new ZodPipe(addTeamMemberSchema)) body: { userId: string },
    @RequestId() rid: string | null,
  ) {
    return this.team.add(auth, jobId, body.userId, rid);
  }

  @Delete('team/:userId')
  @RequirePermission('jobs.team.manage')
  remove(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string, @Param('userId', uuid) userId: string, @RequestId() rid: string | null) {
    return this.team.remove(auth, jobId, userId, rid);
  }

  @Get('scorecard-template')
  @RequirePermission('jobs.read')
  template(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string) {
    return this.team.getScorecardTemplate(auth, jobId);
  }

  @Put('scorecard-template')
  @RequirePermission('jobs.update')
  updateTemplate(
    @Auth() auth: AuthContext,
    @Param('jobId', uuid) jobId: string,
    @Body(new ZodPipe(updateScorecardTemplateSchema)) body: UpdateScorecardTemplateInput,
    @RequestId() rid: string | null,
  ) {
    return this.team.updateScorecardTemplate(auth, jobId, body, rid);
  }
}

@Controller('v1/applications/:applicationId')
export class ApplicationCollaborationController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly comments: CommentsService,
    private readonly interviews: InterviewsService,
    private readonly emails: EmailsService,
  ) {}

  @Get()
  @RequirePermission('candidates.read')
  get(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string) {
    return this.applications.get(auth, id);
  }

  @Get('timeline')
  @RequirePermission('candidates.read')
  timeline(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string, @Query('cursor') cursor?: string, @Query('limit') limit?: string) {
    return this.applications.timeline(auth, id, cursor, parseLimit(limit, 30, 100));
  }

  @Get('comments')
  @RequirePermission('comments.write')
  listComments(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string) {
    return this.comments.list(auth, id);
  }

  @Post('comments')
  @RequirePermission('comments.write')
  addComment(
    @Auth() auth: AuthContext,
    @Param('applicationId', uuid) id: string,
    @Body(new ZodPipe(createCommentSchema)) body: CreateCommentInput,
    @RequestId() rid: string | null,
  ) {
    return this.comments.create(auth, id, body, rid);
  }

  @Post('interviews')
  @RequirePermission('interviews.manage')
  schedule(
    @Auth() auth: AuthContext,
    @Param('applicationId', uuid) id: string,
    @Body(new ZodPipe(scheduleInterviewSchema)) body: ScheduleInterviewInput,
    @RequestId() rid: string | null,
  ) {
    return this.interviews.schedule(auth, id, body, rid);
  }

  @Post('emails/preview')
  @HttpCode(200)
  @RequirePermission('emails.send')
  preview(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string, @Body(new ZodPipe(composeEmailSchema)) body: ComposeEmailInput) {
    return this.emails.preview(auth, id, body);
  }

  @Post('emails')
  @RequirePermission('emails.send')
  send(
    @Auth() auth: AuthContext,
    @Param('applicationId', uuid) id: string,
    @Body(new ZodPipe(composeEmailSchema)) body: ComposeEmailInput,
    @Headers('idempotency-key') key: string | undefined,
    @RequestId() rid: string | null,
  ) {
    return this.emails.send(auth, id, body, idempotency(key), rid);
  }
}

@Controller('v1/comments/:commentId')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Patch()
  @RequirePermission('comments.write')
  update(
    @Auth() auth: AuthContext,
    @Param('commentId', uuid) id: string,
    @Body(new ZodPipe(updateCommentSchema)) body: { body: string },
    @RequestId() rid: string | null,
  ) {
    return this.comments.update(auth, id, body.body, rid);
  }

  @Delete()
  @HttpCode(204)
  @RequirePermission('comments.write')
  remove(@Auth() auth: AuthContext, @Param('commentId', uuid) id: string, @RequestId() rid: string | null) {
    return this.comments.remove(auth, id, rid);
  }
}

@Controller('v1/interviews')
export class InterviewsController {
  constructor(
    private readonly interviews: InterviewsService,
    private readonly scorecards: ScorecardsService,
  ) {}

  @Get()
  @RequirePermission('interviews.read')
  list(@Auth() auth: AuthContext, @Query() q: Record<'when' | 'mine' | 'applicationId' | 'cursor' | 'limit', string | undefined>) {
    const applicationId = q.applicationId && z.uuid().safeParse(q.applicationId).success ? q.applicationId : undefined;
    return this.interviews.list(auth, {
      when: q.when === 'past' ? 'past' : 'upcoming',
      mine: q.mine === 'true',
      applicationId,
      cursor: q.cursor,
      limit: parseLimit(q.limit, 50, 100),
    });
  }

  @Post('conflicts')
  @HttpCode(200)
  @RequirePermission('interviews.manage')
  conflicts(@Auth() auth: AuthContext, @Body(new ZodPipe(conflictCheckSchema)) body: z.infer<typeof conflictCheckSchema>) {
    return this.interviews.conflicts(auth, body);
  }

  @Get(':interviewId')
  @RequirePermission('interviews.read')
  get(@Auth() auth: AuthContext, @Param('interviewId', uuid) id: string) {
    return this.interviews.get(auth, id);
  }

  @Patch(':interviewId')
  @RequirePermission('interviews.manage')
  reschedule(
    @Auth() auth: AuthContext,
    @Param('interviewId', uuid) id: string,
    @Body(new ZodPipe(rescheduleInterviewSchema)) body: RescheduleInterviewInput,
    @RequestId() rid: string | null,
  ) {
    return this.interviews.reschedule(auth, id, body, rid);
  }

  @Post(':interviewId/cancel')
  @HttpCode(200)
  @RequirePermission('interviews.manage')
  cancel(
    @Auth() auth: AuthContext,
    @Param('interviewId', uuid) id: string,
    @Body(new ZodPipe(cancelInterviewSchema)) body: { reason: string; version: number },
    @RequestId() rid: string | null,
  ) {
    return this.interviews.cancel(auth, id, body, rid);
  }

  @Get(':interviewId/documents/:documentId/download')
  @RequirePermission('interviews.read')
  async download(
    @Auth() auth: AuthContext,
    @Param('interviewId', uuid) id: string,
    @Param('documentId', uuid) documentId: string,
    @RequestId() rid: string | null,
    @Res({ passthrough: true }) res: Response,
  ) {
    return download(res, await this.interviews.openDocument(auth, id, documentId, rid));
  }

  @Put(':interviewId/scorecard')
  @RequirePermission('scorecards.submit')
  saveDraft(@Auth() auth: AuthContext, @Param('interviewId', uuid) id: string, @Body(new ZodPipe(saveScorecardSchema)) body: SaveScorecardInput) {
    return this.scorecards.saveDraft(auth, id, body);
  }

  @Post(':interviewId/scorecard/submit')
  @HttpCode(200)
  @RequirePermission('scorecards.submit')
  submit(
    @Auth() auth: AuthContext,
    @Param('interviewId', uuid) id: string,
    @Body(new ZodPipe(saveScorecardSchema)) body: SaveScorecardInput,
    @RequestId() rid: string | null,
  ) {
    return this.scorecards.submit(auth, id, body, rid);
  }
}

@Controller('v1/scorecards/:scorecardId')
export class ScorecardsController {
  constructor(private readonly scorecards: ScorecardsService) {}

  @Post('reopen')
  @HttpCode(200)
  @RequirePermission('scorecards.reopen')
  reopen(
    @Auth() auth: AuthContext,
    @Param('scorecardId', uuid) id: string,
    @Body(new ZodPipe(reopenScorecardSchema)) body: { reason: string },
    @RequestId() rid: string | null,
  ) {
    return this.scorecards.reopen(auth, id, body.reason, rid);
  }
}

@Controller('v1/email-templates')
export class EmailTemplatesController {
  constructor(private readonly emails: EmailsService) {}

  @Get()
  @RequirePermission('emails.send')
  list(@Auth() auth: AuthContext) {
    return this.emails.listTemplates(auth);
  }

  @Post()
  @RequirePermission('email_templates.manage')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(emailTemplateSchema)) body: EmailTemplateInput, @RequestId() rid: string | null) {
    return this.emails.createTemplate(auth, body, rid);
  }

  @Patch(':templateId')
  @RequirePermission('email_templates.manage')
  update(
    @Auth() auth: AuthContext,
    @Param('templateId', uuid) id: string,
    @Body(new ZodPipe(updateEmailTemplateSchema)) body: Partial<EmailTemplateInput> & { version: number },
    @RequestId() rid: string | null,
  ) {
    return this.emails.updateTemplate(auth, id, body, rid);
  }
}
