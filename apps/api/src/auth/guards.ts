import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, type Permission } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/errors';
import { DbService } from '../db/db.service';
import { IS_PUBLIC, REQUIRED_PERMISSION, type AuthedRequest } from './decorators';
import { SESSION_COOKIE, SessionService } from './session.service';

/** Authentification par défaut sur toutes les routes, sauf @Public(). */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    const auth = typeof token === 'string' && token.length > 0 ? await this.sessions.resolve(token) : null;
    if (auth) req.auth = auth;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    if (!auth) throw Errors.unauthenticated();
    return true;
  }
}

/**
 * Contrôle d'accès par rôle, appliqué côté serveur (PRD §2.3).
 * Les refus sont journalisés dans l'audit du tenant.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly logger = new Logger(PermissionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(REQUIRED_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!permission) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const auth = req.auth;
    if (!auth) throw Errors.unauthenticated();
    if (can(auth.role, permission)) return true;

    try {
      await this.db.withTenant(auth.tenantId, (tx) =>
        this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'permission.denied',
          resourceType: 'route',
          metadata: { permission, method: req.method, route: req.route?.path ?? null, role: auth.role },
          requestId: (req.headers['x-request-id'] as string | undefined) ?? null,
        }),
      );
    } catch (err) {
      this.logger.error('Impossible de journaliser un refus de permission', err instanceof Error ? err.stack : err);
    }
    throw Errors.forbidden();
  }
}
