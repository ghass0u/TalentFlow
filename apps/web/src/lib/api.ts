import type { ApiError as ApiErrorBody } from '@talentflow/shared';

/** Erreur API normalisée : code stable, message lisible, erreurs par champ. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string[]> = {},
    readonly meta: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Appel à l'API via le proxy Next (/api → API Nest). Ajoute l'en-tête CSRF
 * exigé par l'API sur les mutations.
 */
export async function api<T>(method: Method, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        // Multipart : le navigateur fixe lui-même le Content-Type et sa frontière.
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'x-requested-with': 'talentflow' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Connexion impossible. Vérifiez votre réseau puis réessayez.');
  }

  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'HTTP_ERROR',
      err?.message ?? 'Une erreur inattendue est survenue.',
      err?.fields ?? {},
      err?.meta ?? {},
    );
  }
  return data as T;
}

/** Lit un jeton transmis en fragment d'URL (#token=…) : il n'est jamais envoyé au serveur web. */
export function readHashToken(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.hash.slice(1)).get('token');
}

/** Chaîne de requête à partir d'un objet ; les valeurs vides sont omises. */
export function qs(params: Record<string, string | string[] | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    const value = Array.isArray(v) ? v.join(',') : v == null ? '' : String(v);
    if (value) sp.set(k, value);
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}
