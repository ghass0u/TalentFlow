'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { api, ApiError, readHashToken } from '@/lib/api';

export default function ConfirmSignupPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // Un seul appel, même en double rendu de développement : le jeton est à usage unique.
    if (started.current) return;
    started.current = true;
    const token = readHashToken();
    if (!token) {
      setError('Lien de confirmation incomplet.');
      return;
    }
    api('POST', '/v1/auth/signup/confirm', { token })
      .then(() => {
        history.replaceState(null, '', window.location.pathname);
        router.replace('/app');
      })
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : 'Une erreur inattendue est survenue.'));
  }, [router]);

  return (
    <>
      <h1 className="text-heading-md font-semibold">Confirmation de votre email</h1>
      <div className="mt-4" aria-live="polite">
        {error ? (
          <div className="flex flex-col gap-4">
            <Alert>{error}</Alert>
            <p className="text-sm text-neutral-700">
              <Link href="/signup" className="font-medium text-brand-700 underline">
                Recommencer l'inscription
              </Link>{' '}
              ou{' '}
              <Link href="/login" className="font-medium text-brand-700 underline">
                se connecter
              </Link>
              .
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-neutral-700">Création de votre espace…</p>
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}
      </div>
    </>
  );
}
