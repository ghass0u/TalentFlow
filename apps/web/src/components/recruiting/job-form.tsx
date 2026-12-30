'use client';

import { useState } from 'react';
import { z } from 'zod';
import {
  createJobSchema,
  CURRENCIES,
  EMPLOYMENT_TYPE_LABELS,
  EMPLOYMENT_TYPES,
  SALARY_PERIOD_LABELS,
  SALARY_PERIODS,
  WORKPLACE_TYPE_LABELS,
  WORKPLACE_TYPES,
  type CreateJobInput,
  type JobDto,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { emptyToNull, useForm } from '@/lib/forms';
import { useUnsavedChangesWarning } from '@/lib/hooks';
import { useActiveMembers } from '@/lib/recruiting';
import { hasPermission, useMe } from '@/lib/session';

const OPTIONAL = [
  'department',
  'location',
  'workplaceType',
  'description',
  'salaryMin',
  'salaryMax',
  'currency',
  'salaryPeriod',
  'hiringManagerId',
  'ownerId',
];

const options = <T extends string>(values: readonly T[], labels?: Record<T, string>, empty?: string) => [
  ...(empty !== undefined ? [{ value: '', label: empty }] : []),
  ...values.map((v) => ({ value: v, label: labels?.[v] ?? v })),
];

/** Formulaire d'offre (US-02.1), largeur max 720 px (PRD §3.1). */
export function JobForm({
  job,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  job?: JobDto;
  submitLabel: string;
  onSubmit: (values: CreateJobInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { data: me } = useMe();
  const canAssign = hasPermission(me, 'jobs.publish');
  const members = useActiveMembers(me);
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesWarning(dirty);

  const { formRef, errors, formError, submitting, handleSubmit } = useForm(
    createJobSchema as z.ZodType<CreateJobInput>,
    async (values) => {
      const payload = { ...values };
      // Le Hiring Manager ne peut pas réassigner : champs absents de la requête.
      if (!canAssign) {
        delete payload.hiringManagerId;
        delete payload.ownerId;
      }
      await onSubmit(payload);
      setDirty(false);
    },
    { transform: emptyToNull(OPTIONAL) },
  );

  const memberOptions = [
    { value: '', label: 'Non assigné' },
    ...(members.data ?? []).map((m) => ({ value: m.userId, label: m.name })),
  ];

  return (
    <form ref={formRef} onSubmit={handleSubmit} onChange={() => setDirty(true)} noValidate className="flex max-w-[720px] flex-col gap-6">
      {formError && <Alert>{formError}</Alert>}

      <Card>
        <h2 className="mb-4 text-heading-sm font-semibold">Poste</h2>
        <div className="flex flex-col gap-4">
          <TextField label="Intitulé du poste" name="title" defaultValue={job?.title} required errors={errors.title} />
          <div className="grid gap-4 md:grid-cols-2">
            <SelectField
              label="Type de contrat"
              name="employmentType"
              defaultValue={job?.employmentType ?? 'cdi'}
              options={options(EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABELS)}
              errors={errors.employmentType}
            />
            <TextField label="Équipe / département" name="department" defaultValue={job?.department ?? ''} errors={errors.department} />
            <TextField label="Localisation" name="location" defaultValue={job?.location ?? ''} hint="Ville ou site." errors={errors.location} />
            <SelectField
              label="Mode de travail"
              name="workplaceType"
              defaultValue={job?.workplaceType ?? ''}
              options={options(WORKPLACE_TYPES, WORKPLACE_TYPE_LABELS, 'Non précisé')}
              errors={errors.workplaceType}
            />
            <TextField
              label="Postes à pourvoir"
              name="openings"
              type="number"
              min={1}
              max={100}
              inputMode="numeric"
              defaultValue={job?.openings ?? 1}
              hint="Plusieurs embauches possibles sur la même offre."
              errors={errors.openings}
              className="tabular"
            />
          </div>
          <TextAreaField
            label="Description"
            name="description"
            rows={12}
            defaultValue={job?.description ?? ''}
            hint="Missions, profil recherché, conditions. Texte simple : les retours à la ligne sont conservés."
            errors={errors.description}
          />
        </div>
      </Card>

      <Card>
        <h2 className="text-heading-sm font-semibold">Rémunération</h2>
        <p className="mb-4 mt-1 text-sm text-neutral-700">Facultative. Affichée sur la page carrière si elle est renseignée.</p>
        <div className="grid gap-4 md:grid-cols-4">
          <TextField label="Minimum" name="salaryMin" inputMode="numeric" defaultValue={job?.salaryMin ?? ''} errors={errors.salaryMin} className="tabular" />
          <TextField label="Maximum" name="salaryMax" inputMode="numeric" defaultValue={job?.salaryMax ?? ''} errors={errors.salaryMax} className="tabular" />
          <SelectField label="Devise" name="currency" defaultValue={job?.currency ?? 'EUR'} options={options(CURRENCIES, undefined, '—')} errors={errors.currency} />
          <SelectField
            label="Périodicité"
            name="salaryPeriod"
            defaultValue={job?.salaryPeriod ?? 'yearly'}
            options={options(SALARY_PERIODS, SALARY_PERIOD_LABELS, '—')}
            errors={errors.salaryPeriod}
          />
        </div>
      </Card>

      {canAssign && (
        <Card>
          <h2 className="mb-4 text-heading-sm font-semibold">Équipe de recrutement</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <SelectField
              label="Responsable recrutement"
              name="ownerId"
              defaultValue={job?.owner?.id ?? me?.user.id ?? ''}
              options={memberOptions}
              errors={errors.ownerId}
            />
            <SelectField
              label="Hiring Manager"
              name="hiringManagerId"
              defaultValue={job?.hiringManager?.id ?? ''}
              options={memberOptions}
              hint="Il accède uniquement à cette offre et à ses candidatures."
              errors={errors.hiringManagerId}
            />
          </div>
        </Card>
      )}

      <div className="flex gap-3">
        <Button type="submit" loading={submitting}>
          {submitLabel}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Annuler
        </Button>
      </div>
    </form>
  );
}
