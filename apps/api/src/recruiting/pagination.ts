import { AppError } from '../common/errors';

/** Curseur opaque (base64url d'un JSON) pour une pagination stable (PRD §1.6). */
export function encodeCursor(value: Record<string, string>): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<K extends string>(cursor: string | undefined, keys: readonly K[]): Record<K, string> | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as Record<string, unknown>;
    if (keys.every((k) => typeof parsed[k] === 'string')) return parsed as Record<K, string>;
  } catch {
    /* curseur invalide */
  }
  throw new AppError(400, 'INVALID_CURSOR', 'Pagination invalide, rechargez la liste.');
}

export function parseLimit(value: string | undefined, fallback = 25, max = 100): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

/** Liste d'UUID passée en paramètre de requête (ex. ?tagIds=a,b). Les valeurs invalides sont ignorées. */
export function parseIdList(value: string | string[] | undefined): string[] {
  const raw = Array.isArray(value) ? value.join(',') : (value ?? '');
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
    .slice(0, 50);
}

/** Échappe les jokers LIKE d'une saisie utilisateur. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
