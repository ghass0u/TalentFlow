'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import {
  ACCEPTED_CV_MIME,
  createCandidateSchema,
  MAX_CV_BYTES,
  type CandidateDto,
  type CreateCandidateInput,
  type DuplicateMatchDto,
} from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/feedback';
import { FileField, SelectField, TextField } from '@/components/ui/field';
import { api } from '@/lib/api';
import { emptyToNull, useForm } from '@/lib/forms';
import { useUnsavedChangesWarning } from '@/lib/hooks';
import { keys, useJobs, useSources } from '@/lib/recruiting';

const OPTIONAL = ['email', 'phone', 'headline', 'city', 'country', 'linkedinUrl', 'jobId'];

/** Ajout manuel (US-03.2) : vérification des doublons avant création, source et information RGPD obligatoires. */
export default function NewCandidatePage() {
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const jobs = useJobs();
  const sources = useSources();
  const [dirty, setDirty] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateMatchDto[] | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [fileError, setFileError] = useState<string[] | undefined>();
  useUnsavedChangesWarning(dirty);

  const { formRef, errors, formError, submitting, handleSubmit } = useForm(
    createCandidateSchema as z.ZodType<CreateCandidateInput>,
    async (values, form) => {
      if (!confirmed) {
        const matches = await api<DuplicateMatchDto[]>('POST', '/v1/candidates/duplicates', {
          email: values.email,
          firstName: values.firstName,
          lastName: values.lastName,
        });
        if (matches.length > 0) {
          setDuplicates(matches);
          return;
        }
      }
      const file = (form.elements.namedItem('cv') as HTMLInputElement).files?.[0];
      if (file && file.size > MAX_CV_BYTES) {
        setFileError(['Le fichier dépasse 20 Mo.']);
        return;
      }
      const body = new FormData();
      for (const [k, v] of Object.entries(values)) if (v != null && v !== '') body.set(k, String(v));
      if (file) body.set('cv', file);
      const created = await api<CandidateDto>('POST', '/v1/candidates', body);
      setDirty(false);
      await queryClient.invalidateQueries({ queryKey: keys.candidates });
      await queryClient.invalidateQueries({ queryKey: keys.jobs });
      router.push(`/app/candidates/${created.id}`);
    },
    { transform: emptyToNull(OPTIONAL) },
  );

  const openJobs = (jobs.data ?? []).filter((j) => j.status === 'open' || j.status === 'paused');

  return (
    <>
      <PageHeader title="Ajouter un candidat" description="Pour un profil reçu par email, cooptation ou rencontré lors d’un événement." />
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        onChange={() => {
          setDirty(true);
          setFileError(undefined);
          // Les doublons sont revérifiés à la prochaine soumission avec les nouvelles valeurs.
          setDuplicates(null);
          setConfirmed(false);
        }}
        noValidate
        className="flex max-w-[720px] flex-col gap-6"
      >
        {formError && <Alert>{formError}</Alert>}

        {duplicates && duplicates.length > 0 && !confirmed && (
          <Alert tone="warning" title="Ce profil existe peut-être déjà">
            <ul className="mt-2 flex flex-col gap-1">
              {duplicates.map((d) => (
                <li key={d.id}>
                  <Link href={`/app/candidates/${d.id}`} className="font-medium underline">
                    {d.name}
                  </Link>{' '}
                  — {d.match === 'email' ? 'même adresse email' : 'même nom'}
                  {d.headline ? ` · ${d.headline}` : ''}
                </li>
              ))}
            </ul>
            <p className="mt-2">
              Ouvrez le profil existant pour y ajouter une candidature, ou créez un nouveau profil si c’est une autre personne.
            </p>
            {duplicates.every((d) => d.match !== 'email') ? (
              <Button type="button" size="sm" variant="secondary" className="mt-3" onClick={() => setConfirmed(true)}>
                C’est une autre personne
              </Button>
            ) : (
              <p className="mt-2 font-medium">Une adresse email ne peut appartenir qu’à un seul profil.</p>
            )}
          </Alert>
        )}

        <Card>
          <h2 className="mb-4 text-heading-sm font-semibold">Identité et contact</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <TextField label="Prénom" name="firstName" required autoComplete="off" errors={errors.firstName} />
            <TextField label="Nom" name="lastName" required autoComplete="off" errors={errors.lastName} />
            <TextField label="Email" name="email" type="email" autoComplete="off" errors={errors.email} />
            <TextField label="Téléphone" name="phone" type="tel" autoComplete="off" errors={errors.phone} />
            <TextField label="Intitulé actuel" name="headline" hint="Par exemple : Développeuse back-end" errors={errors.headline} />
            <TextField label="Ville" name="city" errors={errors.city} />
            <TextField label="Pays" name="country" defaultValue="France" errors={errors.country} />
            <TextField label="Profil LinkedIn" name="linkedinUrl" type="url" placeholder="https://" errors={errors.linkedinUrl} />
          </div>
        </Card>

        <Card>
          <h2 className="mb-4 text-heading-sm font-semibold">Origine et candidature</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <SelectField
              label="Source"
              name="sourceId"
              required
              defaultValue=""
              options={[{ value: '', label: 'Choisir…' }, ...(sources.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
              errors={errors.sourceId}
            />
            <SelectField
              label="Offre (facultatif)"
              name="jobId"
              defaultValue={params.get('jobId') ?? ''}
              options={[{ value: '', label: 'Aucune pour l’instant' }, ...openJobs.map((j) => ({ value: j.id, label: j.title }))]}
              hint="La candidature démarre à l’étape « Nouvelles candidatures »."
              errors={errors.jobId}
            />
          </div>
          <div className="mt-4">
            <FileField
              label="CV (facultatif)"
              name="cv"
              accept={Object.keys(ACCEPTED_CV_MIME).join(',') + ',.pdf,.docx'}
              hint="PDF ou DOCX, 20 Mo maximum."
              errors={fileError ?? errors.cv}
            />
          </div>
        </Card>

        <Card>
          <fieldset aria-describedby={errors.privacyInfoStatus ? 'privacy-error' : 'privacy-hint'}>
            <legend className="text-heading-sm font-semibold">Information de la personne</legend>
            <p id="privacy-hint" className="mb-3 mt-1 text-sm text-neutral-700">
              Le RGPD impose d’informer la personne de la collecte de ses données, au plus tard sous un mois.
            </p>
            <div className="flex flex-col gap-2">
              <label className="flex items-start gap-2 text-sm">
                <input type="radio" name="privacyInfoStatus" value="informed" className="mt-0.5 size-4 accent-brand-700" />
                <span>
                  <span className="font-medium">Déjà informée</span>
                  <span className="block text-neutral-600">La personne connaît la notice de confidentialité (candidature spontanée, échange direct…).</span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="radio" name="privacyInfoStatus" value="to_inform" className="mt-0.5 size-4 accent-brand-700" />
                <span>
                  <span className="font-medium">À informer</span>
                  <span className="block text-neutral-600">Un rappel sera affiché sur la fiche jusqu’à ce que ce soit fait.</span>
                </span>
              </label>
            </div>
            {errors.privacyInfoStatus && (
              <p id="privacy-error" className="mt-1 text-sm text-danger-700">
                {errors.privacyInfoStatus[0]}
              </p>
            )}
          </fieldset>
        </Card>

        <div className="flex gap-3">
          <Button type="submit" loading={submitting} disabled={Boolean(duplicates?.some((d) => d.match === 'email')) && !confirmed}>
            {confirmed ? 'Créer un nouveau profil' : 'Ajouter le candidat'}
          </Button>
          <Button type="button" variant="secondary" onClick={() => router.back()}>
            Annuler
          </Button>
        </div>
      </form>
    </>
  );
}
