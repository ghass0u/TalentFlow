'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { z } from 'zod';
import { localeSchema, organizationNameSchema, timezoneSchema, type TenantDto } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Card, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useForm } from '@/lib/forms';
import { hasPermission, meQueryKey, useMe } from '@/lib/session';

const formSchema = z.object({ name: organizationNameSchema, timezone: timezoneSchema, locale: localeSchema });
type FormValues = z.infer<typeof formSchema>;

const LOCALE_OPTIONS = [
  { value: 'fr', label: 'Français' },
  { value: 'en', label: 'English' },
];

export default function OrganizationSettingsPage() {
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const canEdit = hasPermission(me, 'tenant.settings.update');
  const [saved, setSaved] = useState(false);

  const tenant = useQuery({ queryKey: ['tenant'], queryFn: () => api<TenantDto>('GET', '/v1/tenant') });
  const timezones = useMemo(
    () => Intl.supportedValuesOf('timeZone').map((tz) => ({ value: tz, label: tz.replaceAll('_', ' ') })),
    [],
  );

  const update = useMutation({
    mutationFn: (values: FormValues) => api<TenantDto>('PATCH', '/v1/tenant', values),
    onSuccess: (data) => {
      queryClient.setQueryData(['tenant'], data);
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
      setSaved(true);
    },
  });

  const { formRef, errors, formError, submitting, handleSubmit } = useForm(formSchema, async (values) => {
    setSaved(false);
    await update.mutateAsync(values);
  });

  return (
    <>
      <PageHeader title="Organisation" description="Nom, fuseau horaire et langue par défaut de votre espace." />
      <Card className="max-w-[720px]">
        {tenant.isPending ? (
          <div className="flex flex-col gap-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : tenant.error ? (
          <Alert title="Chargement impossible">{tenant.error.message}</Alert>
        ) : (
          <form ref={formRef} onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
            {formError && <Alert>{formError}</Alert>}
            {saved && <Alert tone="success">Modifications enregistrées.</Alert>}
            {!canEdit && (
              <Alert tone="info">Seul un Admin peut modifier ces paramètres. Ils sont affichés en lecture seule.</Alert>
            )}
            <fieldset disabled={!canEdit} className="flex flex-col gap-5">
              <TextField label="Nom de l'organisation" name="name" defaultValue={tenant.data.name} errors={errors.name} />
              <TextField
                label="Identifiant de l'espace"
                name="slug"
                defaultValue={tenant.data.slug}
                readOnly
                disabled
                hint="L'identifiant ne peut pas être modifié."
              />
              <SelectField
                label="Fuseau horaire"
                name="timezone"
                defaultValue={tenant.data.timezone}
                options={timezones}
                hint="Utilisé par défaut pour les entretiens et l'affichage des dates."
                errors={errors.timezone}
              />
              <SelectField
                label="Langue"
                name="locale"
                defaultValue={tenant.data.locale}
                options={LOCALE_OPTIONS}
                errors={errors.locale}
              />
            </fieldset>
            {canEdit && (
              <div>
                <Button type="submit" loading={submitting}>
                  Enregistrer
                </Button>
              </div>
            )}
          </form>
        )}
      </Card>
    </>
  );
}
