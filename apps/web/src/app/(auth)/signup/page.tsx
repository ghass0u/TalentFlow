'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { signupSchema, type SignupInput } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { TextField } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/forms';

/** Identifiant d'espace proposé à partir du nom d'organisation (modifiable). */
function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export default function SignupPage() {
  const router = useRouter();
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);

  const { formRef, errors, formError, submitting, handleSubmit } = useForm(signupSchema, async (values: SignupInput) => {
    await api('POST', '/v1/auth/signup', values);
    sessionStorage.setItem('tf_signup_email', values.email);
    router.push('/signup/check-email');
  });

  return (
    <>
      <h1 className="text-heading-md font-semibold">Créer votre espace</h1>
      <p className="mt-1 text-sm text-neutral-700">Centralisez vos recrutements dans un espace dédié à votre organisation.</p>

      <form ref={formRef} onSubmit={handleSubmit} noValidate className="mt-6 flex flex-col gap-4">
        {formError && <Alert>{formError}</Alert>}
        <TextField label="Votre nom" name="name" autoComplete="name" required errors={errors.name} />
        <TextField label="Email professionnel" name="email" type="email" autoComplete="email" required errors={errors.email} />
        <TextField
          label="Mot de passe"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          hint="Au moins 12 caractères."
          errors={errors.password}
        />
        <TextField
          label="Nom de l'organisation"
          name="organizationName"
          autoComplete="organization"
          required
          errors={errors.organizationName}
          onChange={(e) => {
            if (!slugEdited) setSlug(slugify(e.target.value));
          }}
        />
        <TextField
          label="Identifiant de l'espace"
          name="slug"
          required
          value={slug}
          onChange={(e) => {
            setSlugEdited(true);
            setSlug(e.target.value);
          }}
          hint="Lettres minuscules, chiffres et tirets. Utilisé dans l'adresse de votre page carrière."
          errors={errors.slug}
        />
        <Button type="submit" loading={submitting} className="mt-2">
          Créer mon espace
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-neutral-700">
        Déjà un compte ?{' '}
        <Link href="/login" className="font-medium text-brand-700 underline-offset-2 hover:underline">
          Se connecter
        </Link>
      </p>
    </>
  );
}
