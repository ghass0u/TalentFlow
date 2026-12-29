'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';

/**
 * Connexion rapide aux comptes de démo (créés par `pnpm db:seed`).
 * Affichée uniquement en développement ; utilise la connexion normale de l'API.
 */
const DEMO_ACCOUNTS = [
  { email: 'admin@demo.test', label: 'Admin', name: 'Sophie Bernard' },
  { email: 'recruteur@demo.test', label: 'Recruteur', name: 'Karim Haddad' },
  { email: 'manager@demo.test', label: 'Hiring Manager', name: 'Julie Moreau' },
  { email: 'interviewer@demo.test', label: 'Interviewer', name: 'Thomas Petit' },
];
const DEMO_PASSWORD = 'demo-talentflow';

export function DevLogin() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (process.env.NODE_ENV !== 'development') return null;

  return (
    <section aria-labelledby="dev-login-title" className="mt-8 rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-4">
      <h2 id="dev-login-title" className="text-sm font-semibold text-neutral-900">
        Comptes de démo <span className="font-normal text-neutral-600">(développement)</span>
      </h2>
      <p className="mt-1 text-xs text-neutral-600">
        Espace « Lumen Studio » créé par <code>pnpm db:seed</code>.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger-700">
          {error}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        {DEMO_ACCOUNTS.map((a) => (
          <Button
            key={a.email}
            variant="secondary"
            size="sm"
            className="h-auto flex-col items-start py-2 text-left"
            loading={pending === a.email}
            onClick={async () => {
              setPending(a.email);
              setError(null);
              try {
                await api('POST', '/v1/auth/login', { email: a.email, password: DEMO_PASSWORD });
                queryClient.clear();
                router.replace('/app');
              } catch (err) {
                setError(
                  err instanceof ApiError && err.status === 401
                    ? 'Compte de démo introuvable : lancez « pnpm db:seed ».'
                    : err instanceof Error
                      ? err.message
                      : 'Connexion impossible.',
                );
                setPending(null);
              }
            }}
          >
            <span className="font-semibold">{a.label}</span>
            <span className="text-xs font-normal text-neutral-600">{a.name}</span>
          </Button>
        ))}
      </div>
    </section>
  );
}
