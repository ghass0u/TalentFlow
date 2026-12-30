import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import {
  closeJobWithDecisionsSchema,
  createOfferSchema,
  offerApprovalSchema,
  offerOutcomeSchema,
  offerSendSchema,
  offerWithdrawSchema,
  reopenJobSchema,
  updateOfferSchema,
  type CloseJobWithDecisionsInput,
  type OfferApprovalInput,
  type OfferOutcomeInput,
  type OfferSendInput,
  type OfferTermsInput,
  type OfferWithdrawInput,
  type ReopenJobInput,
  type UpdateOfferInput,
} from '@talentflow/shared';
import { z } from 'zod';
import { Auth, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { ClosureService } from './closure.service';
import { OffersService } from './offers.service';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => Errors.notFound() });
const versionOnly = z.object({ expectedVersion: z.number().int().nonnegative() });

@Controller('v1/applications/:applicationId/offers')
export class ApplicationOffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @RequirePermission('offers.read')
  list(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string) {
    return this.offers.forApplication(auth, id);
  }

  @Post()
  @RequirePermission('offers.manage')
  create(@Auth() auth: AuthContext, @Param('applicationId', uuid) id: string, @Body(new ZodPipe(createOfferSchema)) body: OfferTermsInput, @RequestId() rid: string | null) {
    return this.offers.create(auth, id, body, rid);
  }
}

@Controller('v1/offers/:offerId')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @RequirePermission('offers.read')
  get(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string) {
    return this.offers.get(auth, id);
  }

  @Patch()
  @RequirePermission('offers.manage')
  update(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string, @Body(new ZodPipe(updateOfferSchema)) body: UpdateOfferInput, @RequestId() rid: string | null) {
    return this.offers.update(auth, id, body, rid);
  }

  @Post('submit')
  @HttpCode(200)
  @RequirePermission('offers.manage')
  submit(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string, @Body(new ZodPipe(versionOnly)) body: { expectedVersion: number }, @RequestId() rid: string | null) {
    return this.offers.submit(auth, id, body.expectedVersion, rid);
  }

  @Post('approval')
  @HttpCode(200)
  @RequirePermission('offers.approve')
  approval(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string, @Body(new ZodPipe(offerApprovalSchema)) body: OfferApprovalInput, @RequestId() rid: string | null) {
    return this.offers.decide(auth, id, body, rid);
  }

  @Post('send')
  @HttpCode(200)
  @RequirePermission('offers.manage')
  send(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string, @Body(new ZodPipe(offerSendSchema)) body: OfferSendInput, @RequestId() rid: string | null) {
    return this.offers.send(auth, id, body, rid);
  }

  @Post('outcome')
  @HttpCode(200)
  @RequirePermission('offers.manage')
  outcome(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string, @Body(new ZodPipe(offerOutcomeSchema)) body: OfferOutcomeInput, @RequestId() rid: string | null) {
    return this.offers.outcome(auth, id, body, rid);
  }

  @Post('withdraw')
  @HttpCode(200)
  @RequirePermission('offers.manage')
  withdraw(@Auth() auth: AuthContext, @Param('offerId', uuid) id: string, @Body(new ZodPipe(offerWithdrawSchema)) body: OfferWithdrawInput, @RequestId() rid: string | null) {
    return this.offers.withdraw(auth, id, body, rid);
  }

  @Get('versions/:number/document')
  @RequirePermission('offers.read')
  async document(
    @Auth() auth: AuthContext,
    @Param('offerId', uuid) id: string,
    @Param('number', new ParseIntPipe({ exceptionFactory: () => Errors.notFound() })) number: number,
    @RequestId() rid: string | null,
    @Res({ passthrough: true }) res: Response,
  ) {
    const doc = await this.offers.document(auth, id, number, rid);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(doc.buffer, {
      type: 'application/pdf',
      length: doc.buffer.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    });
  }
}

@Controller('v1/jobs/:jobId')
export class JobClosureController {
  constructor(private readonly closure: ClosureService) {}

  @Get('closure')
  @RequirePermission('jobs.close')
  preview(@Auth() auth: AuthContext, @Param('jobId', uuid) id: string) {
    return this.closure.preview(auth, id);
  }

  @Post('close')
  @HttpCode(200)
  @RequirePermission('jobs.close')
  close(@Auth() auth: AuthContext, @Param('jobId', uuid) id: string, @Body(new ZodPipe(closeJobWithDecisionsSchema)) body: CloseJobWithDecisionsInput, @RequestId() rid: string | null) {
    return this.closure.close(auth, id, body, rid);
  }

  @Post('reopen')
  @HttpCode(200)
  @RequirePermission('jobs.close')
  reopen(@Auth() auth: AuthContext, @Param('jobId', uuid) id: string, @Body(new ZodPipe(reopenJobSchema)) body: ReopenJobInput, @RequestId() rid: string | null) {
    return this.closure.reopen(auth, id, body, rid);
  }
}
