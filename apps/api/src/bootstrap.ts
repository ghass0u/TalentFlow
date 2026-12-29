import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { requestId } from './common/http.middleware';

/** Configuration HTTP commune à l'exécution et aux tests. */
export function configureApp(app: INestApplication) {
  const http = app.getHttpAdapter().getInstance();
  http.disable('x-powered-by');
  http.set('trust proxy', 'loopback');
  app.use(requestId);
  app.use(cookieParser());
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.enableShutdownHooks();
}
