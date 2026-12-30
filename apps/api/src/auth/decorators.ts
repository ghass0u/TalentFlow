import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Permission } from '@talentflow/shared';
import type { AuthContext } from './session.service';

export const IS_PUBLIC = 'tf:isPublic';
export const REQUIRED_PERMISSION = 'tf:permission';
export const SKIP_CSRF = 'tf:skipCsrf';

/** Route accessible sans session (inscription, connexion, page carrière…). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Webhook entrant authentifié par signature (pas de cookie de session, donc pas de CSRF). */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF, true);

/** Exige une permission du rôle courant, vérifiée côté serveur par PermissionGuard. */
export const RequirePermission = (permission: Permission) => SetMetadata(REQUIRED_PERMISSION, permission);

export type AuthedRequest = Request & { auth?: AuthContext };

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<AuthedRequest>().auth;
  if (!auth) throw new Error('Auth() utilisé sur une route publique');
  return auth;
});

export const RequestId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): string | null =>
    (ctx.switchToHttp().getRequest<Request>().headers['x-request-id'] as string | undefined) ?? null,
);
