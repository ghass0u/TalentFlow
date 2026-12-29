import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Identifiant de corrélation propagé dans les logs et l'audit. */
export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  req.headers['x-request-id'] = id;
  res.setHeader('x-request-id', id);
  next();
}

