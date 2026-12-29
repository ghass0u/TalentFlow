import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Charge le premier fichier .env trouvé en remontant depuis ce module (racine du
 * monorepo en local). Les variables déjà définies dans l'environnement priment.
 */
export function loadLocalEnv(start = __dirname): void {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
