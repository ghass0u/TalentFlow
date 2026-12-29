import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/config';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbExecutor = Database | Tx;

/**
 * Deux connexions distinctes :
 *
 * - `withTenant()` : connexion applicative soumise à la RLS. À utiliser pour
 *   TOUTE opération métier. Le tenant est fixé pour la durée de la transaction.
 *
 * - `system` : connexion propriétaire, qui contourne la RLS. Réservée aux
 *   opérations qui précèdent ou dépassent un tenant (inscription, connexion,
 *   résolution de session, acceptation d'invitation, outbox). Chaque requête
 *   système doit filtrer explicitement par tenant quand elle en touche un.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly appPool: Pool;
  private readonly ownerPool: Pool;
  private readonly app: Database;
  readonly system: Database;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.appPool = new Pool({ connectionString: config.DATABASE_URL, max: 10 });
    this.ownerPool = new Pool({ connectionString: config.DATABASE_OWNER_URL, max: 5 });
    this.app = drizzle(this.appPool, { schema });
    this.system = drizzle(this.ownerPool, { schema });
  }

  async withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.app.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`);
      return fn(tx);
    });
  }

  async onModuleDestroy() {
    await Promise.all([this.appPool.end(), this.ownerPool.end()]);
  }
}

/** Code d'erreur PostgreSQL de violation d'unicité. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = (err as { cause?: unknown })?.cause ?? err;
  const pgErr = e as { code?: string; constraint?: string };
  return pgErr?.code === '23505' && (!constraint || pgErr.constraint === constraint);
}
