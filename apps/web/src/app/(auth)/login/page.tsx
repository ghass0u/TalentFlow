'use client';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { loginSchema, type LoginInput } from '@talentflow/shared';
import { DevLogin } from '@/components/layout/dev-login';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { TextField } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/forms';

export default function LoginPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { formRef, errors, formError, submitting, handleSubmit } = useForm(loginSchema, async (values: LoginInput) => {
    await api('POST', '/v1/auth/login', values);
    queryClient.clear();
    router.replace('/app');
  });

  return (
    <>
      <h1 className="text-heading-md font-semibold">Se connecter</h1>
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="mt-6 flex flex-col gap-4">
        {formError && <Alert>{formError}</Alert>}
        <TextField label="Email" name="email" type="email" autoComplete="email" required errors={errors.email} />
        <TextField
          label="Mot de passe"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          errors={errors.password}
        />
        <Button type="submit" loading={submitting} className="mt-2">
          Se connecter
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-neutral-700">
        Pas encore d'espace ?{' '}
        <Link href="/signup" className="font-medium text-brand-700 underline-offset-2 hover:underline">
          Créer un espace
        </Link>
      </p>
      <DevLogin />
    </>
  );
}
