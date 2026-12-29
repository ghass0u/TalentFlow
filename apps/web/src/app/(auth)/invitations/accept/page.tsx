'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import {
  passwordSchema,
  personNameSchema,
  ROLE_LABELS,
  type InvitationPreviewDto,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { TextField } from '@/components/ui/field';
import { api, ApiError, readHashToken } from '@/lib/api';
import { useForm } from '@/lib/forms';

const newAccountSchema = z.object({ name: personNameSchema, password: passwordSchema });
const existingAccountSchema = z.object({ password: z.string().min(1, 'Mot de passe requis') });

export default function AcceptInvitationPage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [preview, setPreview] = useState<InvitationPreviewDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const t = readHashToken();
    if (!t) {
      setLoadError('Lien d’invitation incomplet.');
      return;
    }
    setToken(t);
    api<InvitationPreviewDto>('POST', '/v1/invitations/preview', { token: t })
      .then(setPreview)
      .catch((err: unknown) => setLoadError(err instanceof ApiError ? err.message : 'Une erreur inattendue est survenue.'));
  }, []);

  const schema = useMemo(() => (preview?.accountExists ? existingAccountSchema : newAccountSchema), [preview]);
  const { formRef, errors, formError, submitting, handleSubmit } = useForm<{ name?: string; password: string }>(
    schema,
    async (values) => {
      await api('POST', '/v1/invitations/accept', { token, ...values });
      history.replaceState(null, '', window.location.pathname);
      router.replace('/app');
    },
  );

  if (loadError) {
    return (
      <>
        <h1 className="text-heading-md font-semibold">Invitation</h1>
        <div className="mt-4">
          <Alert>{loadError}</Alert>
        </div>
      </>
    );
  }

  if (!preview) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-8 w-3/4" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }

  return (
    <>
      <h1 className="text-heading-md font-semibold">Rejoindre {preview.organizationName}</h1>
      <p className="mt-2 text-sm text-neutral-700">
        Vous êtes invité·e en tant que <strong className="text-neutral-950">{ROLE_LABELS[preview.role]}</strong> avec
        l'adresse <strong className="text-neutral-950">{preview.email}</strong>.
      </p>

      <form ref={formRef} onSubmit={handleSubmit} noValidate className="mt-6 flex flex-col gap-4">
        {formError && <Alert>{formError}</Alert>}
        {preview.accountExists ? (
          <TextField
            label="Mot de passe de votre compte"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            hint="Un compte TalentFlow existe déjà pour cette adresse."
            errors={errors.password}
          />
        ) : (
          <>
            <TextField label="Votre nom" name="name" autoComplete="name" required errors={errors.name} />
            <TextField
              label="Choisissez un mot de passe"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              hint="Au moins 12 caractères."
              errors={errors.password}
            />
          </>
        )}
        <Button type="submit" loading={submitting} className="mt-2">
          Rejoindre l'espace
        </Button>
      </form>
    </>
  );
}
