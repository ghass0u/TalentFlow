import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SKIP_CSRF } from '../auth/decorators';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { Errors } from './errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'talentflow';

/**
 * Protection CSRF pour l'authentification par cookie :
 * - cookie SameSite=Lax ;
 * - en-tête personnalisé obligatoire sur les requêtes mutantes : un site tiers ne
 *   peut pas l'ajouter sans pré-requête CORS, que l'API n'autorise pas ;
 * - si un en-tête Origin est présent, il doit correspondre à l'origine du front.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;
    if (this.reflector.getAllAndOverride<boolean>(SKIP_CSRF, [context.getHandler(), context.getClass()])) return true;
    const origin = req.headers.origin;
    if (req.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) throw Errors.csrf();
    if (origin && origin !== this.config.WEB_ORIGIN) throw Errors.csrf();
    return true;
  }
}
