import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(4000),
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  DATABASE_OWNER_URL: z.string().min(1),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().default(1025),
  MAIL_FROM: z.string().default('TalentFlow <no-reply@talentflow.local>'),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(168),
  /** Désactivé en test : les tests déclenchent le traitement de l'outbox explicitement. */
  OUTBOX_POLLING: z.enum(['on', 'off']).default('on'),
  /** Tâches planifiées (rappels, conservation, nettoyage des exports). Désactivées dans les tests. */
  SCHEDULER: z.enum(['on', 'off']).default('on'),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  /** Dossier des fichiers candidats (stockage objet simulé en local). */
  STORAGE_DIR: z.string().default('storage'),
  /** Clé AES-256 (32 octets en base64) des jetons des connecteurs. Obligatoire en production. */
  INTEGRATIONS_KEY: z.string().optional(),
  /** Ancienne clé, acceptée en lecture pendant une rotation. */
  INTEGRATIONS_KEY_PREVIOUS: z.string().optional(),
  /** Secret HMAC des webhooks de livraison d'emails. Obligatoire en production. */
  EMAIL_WEBHOOK_SECRET: z.string().min(16).optional(),
});

export type AppConfig = z.infer<typeof envSchema> & { isProduction: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Configuration invalide : ${z.prettifyError(parsed.error)}`);
  }
  const isProduction = parsed.data.NODE_ENV === 'production';
  if (isProduction && (!parsed.data.INTEGRATIONS_KEY || !parsed.data.EMAIL_WEBHOOK_SECRET)) {
    throw new Error('Configuration invalide : INTEGRATIONS_KEY et EMAIL_WEBHOOK_SECRET sont obligatoires en production.');
  }
  return { ...parsed.data, isProduction };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
