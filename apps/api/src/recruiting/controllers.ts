import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  addTagSchema,
  closeJobSchema,
  createApplicationSchema,
  createCandidateSchema,
  createJobSchema,
  duplicateCheckSchema,
  JOB_STATUSES,
  MAX_CV_BYTES,
  mergeCandidatesSchema,
  publicApplicationSchema,
  stageTransitionSchema,
  updateCandidateSchema,
  updateJobSchema,
  APPLICATION_STATUSES,
  type ApplicationStatus,
  type CreateCandidateInput,
  type CreateJobInput,
  type JobStatus,
  type PublicApplicationInput,
  type StageTransitionInput,
  type UpdateCandidateInput,
  type UpdateJobInput,
} from '@talentflow/shared';
import { Auth, Public, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import type { UploadedFile as File } from '../files/file-validation';
import { CandidatesService } from './candidates.service';
import { CareersService } from './careers.service';
import { DocumentsService } from './documents.service';
import { JobsService } from './jobs.service';
import { parseIdList, parseLimit } from './pagination';
import { PipelineService, type ApplicationFilters } from './pipeline.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });
const cvUpload = FileInterceptor('cv', { limits: { fileSize: MAX_CV_BYTES, files: 1, fields: 30 }, defParamCharset: 'utf8' });

function parseEnumList<T extends string>(value: string | undefined, allowed: readonly T[]): T[] {
  return (value ?? '').split(',').filter((v): v is T => (allowed as readonly string[]).includes(v));
}

type FilterQuery = Record<'q' | 'stageIds' | 'sourceIds' | 'ownerIds' | 'tagIds' | 'status' | 'cursor' | 'limit', string | undefined>;

function applicationFilters(q: FilterQuery): ApplicationFilters {
  return {
    q: q.q?.slice(0, 100),
    stageIds: parseIdList(q.stageIds),
    sourceIds: parseIdList(q.sourceIds),
    ownerIds: parseIdList(q.ownerIds),
    tagIds: parseIdList(q.tagIds),
    status: parseEnumList<ApplicationStatus>(q.status, APPLICATION_STATUSES),
  };
}

@Controller('v1/jobs')
export class JobsController {
  constructor(
    private readonly jobs: JobsService,
    private readonly pipeline: PipelineService,
  ) {}

  @Get()
  @RequirePermission('jobs.read')
  list(@Auth() auth: AuthContext, @Query('status') status?: string) {
    return this.jobs.list(auth, { status: parseEnumList<JobStatus>(status, JOB_STATUSES) });
  }

  @Post()
  @RequirePermission('jobs.create')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(createJobSchema)) body: CreateJobInput, @RequestId() rid: string | null) {
    return this.jobs.create(auth, body, rid);
  }

  @Get(':jobId')
  @RequirePermission('jobs.read')
  get(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string) {
    return this.jobs.get(auth, jobId);
  }

  @Patch(':jobId')
  @RequirePermission('jobs.update')
  update(
    @Auth() auth: AuthContext,
    @Param('jobId', uuid) jobId: string,
    @Body(new ZodPipe(updateJobSchema)) body: UpdateJobInput,
    @RequestId() rid: string | null,
  ) {
    return this.jobs.update(auth, jobId, body, rid);
  }

  @Post(':jobId/publish')
  @HttpCode(200)
  @RequirePermission('jobs.publish')
  publish(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string, @RequestId() rid: string | null) {
    return this.jobs.publish(auth, jobId, rid);
  }

  @Post(':jobId/pause')
  @HttpCode(200)
  @RequirePermission('jobs.publish')
  pause(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string, @RequestId() rid: string | null) {
    return this.jobs.pause(auth, jobId, rid);
  }

  @Post(':jobId/close')
  @HttpCode(200)
  @RequirePermission('jobs.publish')
  close(
    @Auth() auth: AuthContext,
    @Param('jobId', uuid) jobId: string,
    @Body(new ZodPipe(closeJobSchema)) body: { reason: string },
    @RequestId() rid: string | null,
  ) {
    return this.jobs.close(auth, jobId, body.reason, rid);
  }

  @Get(':jobId/pipeline')
  @RequirePermission('jobs.read')
  getPipeline(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string, @Query() q: FilterQuery) {
    return this.pipeline.pipeline(auth, jobId, applicationFilters(q));
  }

  @Get(':jobId/applications')
  @RequirePermission('jobs.read')
  applications(@Auth() auth: AuthContext, @Param('jobId', uuid) jobId: string, @Query() q: FilterQuery) {
    return this.pipeline.list(auth, jobId, applicationFilters(q), q.cursor, parseLimit(q.limit, 25));
  }
}

@Controller('v1')
export class RecruitingRefsController {
  constructor(
    private readonly jobs: JobsService,
    private readonly candidates: CandidatesService,
  ) {}

  @Get('sources')
  @RequirePermission('candidates.read')
  sources(@Auth() auth: AuthContext) {
    return this.jobs.listSources(auth);
  }

  @Get('tags')
  @RequirePermission('candidates.read')
  tags(@Auth() auth: AuthContext) {
    return this.candidates.listTags(auth);
  }
}

@Controller('v1/applications')
export class ApplicationsController {
  constructor(private readonly pipeline: PipelineService) {}

  @Post(':applicationId/stage-transitions')
  @HttpCode(200)
  @RequirePermission('pipeline.move')
  transition(
    @Auth() auth: AuthContext,
    @Param('applicationId', uuid) applicationId: string,
    @Body(new ZodPipe(stageTransitionSchema)) body: StageTransitionInput,
  ) {
    return this.pipeline.transition(auth, applicationId, body);
  }
}

@Controller('v1/candidates')
export class CandidatesController {
  constructor(
    private readonly candidates: CandidatesService,
    private readonly documents: DocumentsService,
  ) {}

  @Get()
  @RequirePermission('candidates.read')
  search(@Auth() auth: AuthContext, @Query() q: Record<'q' | 'tagIds' | 'sourceIds' | 'jobIds' | 'cursor' | 'limit', string | undefined>) {
    return this.candidates.search(
      auth,
      { q: q.q?.slice(0, 100), tagIds: parseIdList(q.tagIds), sourceIds: parseIdList(q.sourceIds), jobIds: parseIdList(q.jobIds) },
      q.cursor,
      parseLimit(q.limit, 25),
    );
  }

  /** POST : les critères (email, nom) ne doivent pas apparaître dans une URL. */
  @Post('duplicates')
  @HttpCode(200)
  @RequirePermission('candidates.write')
  duplicates(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(duplicateCheckSchema)) body: { email?: string | null; firstName?: string; lastName?: string },
  ) {
    return this.candidates.findDuplicates(auth, body);
  }

  @Post()
  @RequirePermission('candidates.write')
  @UseInterceptors(cvUpload)
  async create(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(createCandidateSchema)) body: CreateCandidateInput,
    @UploadedFile() file: File | undefined,
    @RequestId() rid: string | null,
  ) {
    const cv = file && file.size > 0 ? await this.documents.prepare(file) : null;
    return this.candidates.create(auth, body, cv, rid);
  }

  @Get(':candidateId')
  @RequirePermission('candidates.read')
  get(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string) {
    return this.candidates.get(auth, candidateId);
  }

  @Patch(':candidateId')
  @RequirePermission('candidates.write')
  update(
    @Auth() auth: AuthContext,
    @Param('candidateId', uuid) candidateId: string,
    @Body(new ZodPipe(updateCandidateSchema)) body: UpdateCandidateInput,
    @RequestId() rid: string | null,
  ) {
    return this.candidates.update(auth, candidateId, body, rid);
  }

  @Get(':candidateId/duplicates')
  @RequirePermission('candidates.merge')
  async duplicatesOf(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string) {
    const c = await this.candidates.get(auth, candidateId);
    return this.candidates.findDuplicates(auth, { email: c.email, firstName: c.firstName, lastName: c.lastName }, candidateId);
  }

  @Post(':candidateId/merge')
  @HttpCode(200)
  @RequirePermission('candidates.merge')
  merge(
    @Auth() auth: AuthContext,
    @Param('candidateId', uuid) candidateId: string,
    @Body(new ZodPipe(mergeCandidatesSchema)) body: { duplicateId: string },
    @RequestId() rid: string | null,
  ) {
    return this.candidates.merge(auth, candidateId, body.duplicateId, rid);
  }

  @Post(':candidateId/applications')
  @RequirePermission('applications.write')
  addApplication(
    @Auth() auth: AuthContext,
    @Param('candidateId', uuid) candidateId: string,
    @Body(new ZodPipe(createApplicationSchema)) body: { jobId: string; sourceId: string },
    @RequestId() rid: string | null,
  ) {
    return this.candidates.addApplication(auth, candidateId, body, rid);
  }

  @Post(':candidateId/documents')
  @RequirePermission('candidates.write')
  @UseInterceptors(cvUpload)
  upload(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @UploadedFile() file: File | undefined) {
    return this.documents.upload(auth, candidateId, file);
  }

  @Get(':candidateId/documents/:documentId/download')
  @RequirePermission('candidates.read')
  async download(
    @Auth() auth: AuthContext,
    @Param('candidateId', uuid) candidateId: string,
    @Param('documentId', uuid) documentId: string,
    @RequestId() rid: string | null,
    @Res({ passthrough: true }) res: Response,
  ) {
    const doc = await this.documents.open(auth, candidateId, documentId, rid);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(doc.stream, {
      type: doc.mimeType,
      length: doc.size,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    });
  }

  @Post(':candidateId/tags')
  @RequirePermission('candidates.write')
  addTag(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @Body(new ZodPipe(addTagSchema)) body: { label: string }) {
    return this.candidates.addTag(auth, candidateId, body.label);
  }

  @Delete(':candidateId/tags/:tagId')
  @RequirePermission('candidates.write')
  removeTag(@Auth() auth: AuthContext, @Param('candidateId', uuid) candidateId: string, @Param('tagId', uuid) tagId: string) {
    return this.candidates.removeTag(auth, candidateId, tagId);
  }
}

/** Page carrière publique : aucune session, limitation de débit sur le dépôt. */
@Controller('v1/public/careers')
@Public()
export class CareersController {
  constructor(private readonly careers: CareersService) {}

  @Get(':tenantSlug')
  page(@Param('tenantSlug') tenantSlug: string) {
    return this.careers.careersPage(tenantSlug.slice(0, 64));
  }

  /** Flux XML des offres publiées (job boards, export simple). */
  @Get(':tenantSlug/jobs.xml')
  @Header('content-type', 'application/xml; charset=utf-8')
  @Header('cache-control', 'public, max-age=300')
  feed(@Param('tenantSlug') tenantSlug: string) {
    return this.careers.feed(tenantSlug.slice(0, 64));
  }

  @Get(':tenantSlug/jobs/:jobSlug')
  job(@Param('tenantSlug') tenantSlug: string, @Param('jobSlug') jobSlug: string) {
    return this.careers.job(tenantSlug.slice(0, 64), jobSlug.slice(0, 100));
  }

  @Post(':tenantSlug/jobs/:jobSlug/applications')
  @HttpCode(202)
  @UseGuards(ThrottlerGuard)
  @UseInterceptors(cvUpload)
  async apply(
    @Param('tenantSlug') tenantSlug: string,
    @Param('jobSlug') jobSlug: string,
    @Body(new ZodPipe(publicApplicationSchema)) body: PublicApplicationInput,
    @UploadedFile() file: File | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const key = idempotencyKey && /^[\w-]{8,100}$/.test(idempotencyKey) ? idempotencyKey : undefined;
    await this.careers.apply(tenantSlug.slice(0, 64), jobSlug.slice(0, 100), body, file, key);
    return { status: 'received' };
  }
}
