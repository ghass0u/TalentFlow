import { Body, Controller, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { acceptInvitationSchema, tokenSchema, type AcceptInvitationInput, type InvitationPreviewDto } from '@talentflow/shared';
import { Public, type AuthedRequest } from '../auth/decorators';
import { SESSION_COOKIE } from '../auth/session.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { ZodPipe } from '../common/zod.pipe';
import { InvitationsService } from './invitations.service';

/** Le jeton circule dans le corps (POST), jamais dans l'URL ni les logs d'accès. */
@Controller('v1/invitations')
@Public()
@UseGuards(ThrottlerGuard)
export class InvitationsController {
  constructor(
    private readonly invitations: InvitationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('preview')
  @HttpCode(200)
  preview(@Body(new ZodPipe(tokenSchema)) body: { token: string }): Promise<InvitationPreviewDto> {
    return this.invitations.preview(body.token);
  }

  @Post('accept')
  @HttpCode(200)
  async accept(
    @Body(new ZodPipe(acceptInvitationSchema)) body: AcceptInvitationInput,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.invitations.accept(body, req.auth, req.headers['user-agent']);
    res.cookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: '/',
      expires: session.expiresAt,
    });
    return { status: 'ok' };
  }
}
