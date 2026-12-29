import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiError } from '@talentflow/shared';

/** Erreur métier : code stable pour le front, message lisible, jamais de détail technique. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string[]>,
    /** Données non sensibles utiles au front (ex. identifiant du doublon détecté). */
    readonly meta?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const Errors = {
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Veuillez vous connecter.'),
  forbidden: () => new AppError(403, 'FORBIDDEN', "Vous n'avez pas les droits pour effectuer cette action."),
  /** Utilisé aussi pour les ressources hors scope : ne jamais confirmer leur existence. */
  notFound: () => new AppError(404, 'NOT_FOUND', 'Ressource introuvable.'),
  csrf: () => new AppError(403, 'CSRF_REJECTED', 'Requête refusée.'),
  conflict: (meta?: Record<string, unknown>) =>
    new AppError(
      409,
      'VERSION_CONFLICT',
      'Ces données ont été modifiées par quelqu’un d’autre entre-temps. Rechargez pour voir la dernière version.',
      undefined,
      meta,
    ),
};

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: ApiError = { error: { code: 'INTERNAL_ERROR', message: 'Une erreur inattendue est survenue.' } };

    if (exception instanceof AppError) {
      status = exception.status;
      body = { error: { code: exception.code, message: exception.message, fields: exception.fields, meta: exception.meta } };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      if (status === 413) {
        const message = 'Le fichier dépasse la taille maximale de 20 Mo.';
        body = { error: { code: 'FILE_REJECTED', message, fields: { file: [message] } } };
        status = 422;
      } else {
        const code = status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR';
        const message = status === 429 ? 'Trop de tentatives, réessayez dans un instant.' : exception.message;
        body = { error: { code, message } };
      }
    } else {
      // Le détail technique reste dans les logs, jamais dans la réponse.
      this.logger.error(
        `requestId=${req.headers['x-request-id'] ?? '-'} ${req.method} ${req.route?.path ?? req.path}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    res.status(status).json(body);
  }
}
