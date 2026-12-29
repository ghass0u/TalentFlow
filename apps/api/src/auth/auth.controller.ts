import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  loginSchema,
  signupSchema,
  switchTenantSchema,
  tokenSchema,
  type LoginInput,
  type MeDto,
  type SignupInput,
} from '@talentflow/shared';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService, type IssuedSession } from './auth.service';
import { Auth, Public } from './decorators';
import { SESSION_COOKIE, type AuthContext } from './session.service';

@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private setCookie(res: Response, session: IssuedSession) {
    res.cookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.isProduction,
      path: '/',
      expires: session.expiresAt,
    });
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('signup')
  @HttpCode(202)
  async signup(@Body(new ZodPipe(signupSchema)) body: SignupInput) {
    await this.authService.signup(body);
    return { status: 'confirmation_sent' };
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('signup/confirm')
  @HttpCode(200)
  async confirm(
    @Body(new ZodPipe(tokenSchema)) body: { token: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.setCookie(res, await this.authService.confirmSignup(body.token, req.headers['user-agent']));
    return { status: 'ok' };
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(loginSchema)) body: LoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.setCookie(res, await this.authService.login(body, req.headers['user-agent']));
    return { status: 'ok' };
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Auth() auth: AuthContext, @Res({ passthrough: true }) res: Response) {
    await this.authService.logout(auth);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @Post('switch-tenant')
  @HttpCode(200)
  async switchTenant(@Auth() auth: AuthContext, @Body(new ZodPipe(switchTenantSchema)) body: { tenantId: string }) {
    await this.authService.switchTenant(auth, body.tenantId);
    return { status: 'ok' };
  }
}

@Controller('v1/me')
export class MeController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  me(@Auth() auth: AuthContext): Promise<MeDto> {
    return this.authService.me(auth);
  }
}
