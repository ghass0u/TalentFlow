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
});

export type AppConfig = z.infer<typeof envSchema> & { isProduction: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Configuration invalide : ${z.prettifyError(parsed.error)}`);
  }
  return { ...parsed.data, isProduction: parsed.data.NODE_ENV === 'production' };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
