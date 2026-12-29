'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

export default function CheckEmailPage() {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => setEmail(sessionStorage.getItem('tf_signup_email')), []);

  return (
    <>
      <h1 className="text-heading-md font-semibold">Vérifiez votre boîte mail</h1>
      <p className="mt-3 text-md text-neutral-700">
        Nous avons envoyé un lien de confirmation{email ? <> à <strong className="text-neutral-950">{email}</strong></> : null}. Il
        expire dans 24 heures.
      </p>
      <p className="mt-3 text-sm text-neutral-700">
        En local, les emails sont visibles dans Mailpit :{' '}
        <a href="http://localhost:8025" className="font-medium text-brand-700 underline" target="_blank" rel="noreferrer">
          localhost:8025
        </a>
        .
      </p>
      <p className="mt-6 text-sm text-neutral-700">
        Mauvaise adresse ?{' '}
        <Link href="/signup" className="font-medium text-brand-700 underline-offset-2 hover:underline">
          Recommencer l'inscription
        </Link>
      </p>
    </>
  );
}
