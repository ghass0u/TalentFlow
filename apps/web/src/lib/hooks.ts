'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

/** Valeur différée (debounce 300 ms, PRD §3.3 D/E). */
export function useDebounced<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

/**
 * Filtres conservés dans l'URL (partage interne, retour arrière). Uniquement des
 * identifiants et des mots-clés : jamais de donnée personnelle (PRD §3.3 D).
 */
export function useUrlFilters<K extends string>(keys: readonly K[]) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const values = Object.fromEntries(keys.map((k) => [k, params.get(k) ?? ''])) as Record<K, string>;
  const lists = Object.fromEntries(keys.map((k) => [k, (params.get(k) ?? '').split(',').filter(Boolean)])) as Record<K, string[]>;

  const set = useCallback(
    (updates: Partial<Record<K, string | string[]>>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(updates) as [K, string | string[] | undefined][]) {
        const value = Array.isArray(v) ? v.join(',') : (v ?? '');
        if (value) next.set(k, value);
        else next.delete(k);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );

  const reset = useCallback(() => router.replace(pathname, { scroll: false }), [pathname, router]);
  const activeCount = keys.filter((k) => values[k]).length;
  return { values, lists, set, reset, activeCount };
}

/** Avertit avant de quitter une page dont le formulaire n'est pas enregistré (US-02.1). */
export function useUnsavedChangesWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
}
