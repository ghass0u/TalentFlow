// Recrée entièrement le schéma (le journal d'audit refuse TRUNCATE/DELETE par conception).
import pg from 'pg';
import { runMigrations } from './migrate.mjs';

export async function resetDatabase(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`
      DROP SCHEMA IF EXISTS drizzle CASCADE;
      DROP SCHEMA IF EXISTS public CASCADE;
      CREATE SCHEMA public;
      GRANT USAGE ON SCHEMA public TO talentflow_app;
      CREATE EXTENSION IF NOT EXISTS citext;
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
      CREATE EXTENSION IF NOT EXISTS unaccent;
    `);
  } finally {
    await client.end();
  }
  await runMigrations(url);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL manquant');
  if (!process.argv.includes('--yes')) {
    console.error('Cette commande efface toutes les données. Relancer avec --yes pour confirmer.');
    process.exit(1);
  }
  await resetDatabase(url);
  console.log('Base réinitialisée.');
}
