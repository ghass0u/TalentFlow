'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { z } from 'zod';
import {
  ACCEPTED_CV_MIME,
  EMPLOYMENT_TYPE_LABELS,
  MAX_CV_BYTES,
  publicApplicationSchema,
  WORKPLACE_TYPE_LABELS,
  type PublicApplicationInput,
  type PublicJobDto,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { FileField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { emptyToNull, useForm } from '@/lib/forms';
import { formatSalary } from '@/lib/format';

function ApplyForm({ job, tenantSlug, jobSlug }: { job: PublicJobDto; tenantSlug: string; jobSlug: string }) {
  // Une clé par tentative : un double clic ou un renvoi après coupure réseau ne crée pas de doublon.
  const idempotencyKey = useRef<string>(crypto.randomUUID());
  const [sent, setSent] = useState(false);
  const [cvError, setCvError] = useState<string[] | undefined>();
  const [showNotice, setShowNotice] = useState(false);
  const channel = useSearchParams().get('canal')?.slice(0, 40) ?? null;

  const { formRef, errors, formError, submitting, handleSubmit } = useForm(
    publicApplicationSchema as z.ZodType<PublicApplicationInput>,
    async (_values, form) => {
      const file = (form.elements.namedItem('cv') as HTMLInputElement).files?.[0];
      if (!file) {
        setCvError(['Ajoutez votre CV.']);
        return;
      }
      if (file.size > MAX_CV_BYTES) {
        setCvError(['Le fichier dépasse 20 Mo.']);
        return;
      }
      const body = new FormData(form);
      // Lien de diffusion suivi (?canal=linkedin…) : sert uniquement à renseigner la source.
      if (channel) body.set('channel', channel);
      try {
        await api('POST', `/v1/public/careers/${tenantSlug}/jobs/${jobSlug}/applications`, body, {
          'idempotency-key': idempotencyKey.current,
        });
        setSent(true);
      } catch (err) {
        if (err instanceof ApiError && err.fields.cv) setCvError(err.fields.cv);
        throw err;
      }
    },
    { transform: emptyToNull(['phone', 'linkedinUrl']) },
  );

  if (sent) {
    return (
      <div role="status" className="rounded-lg border border-success-700/30 bg-success-100 p-6">
        <h2 className="text-heading-sm font-semibold text-success-700">Candidature envoyée</h2>
        <p className="mt-2 text-sm text-neutral-900">
          Merci ! L’équipe de {job.organizationName} a bien reçu votre candidature. Un email de confirmation vous a été envoyé.
        </p>
        <Link href={`/careers/${tenantSlug}`} className="mt-4 inline-block text-sm font-medium text-brand-700 underline">
          Voir les autres offres
        </Link>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onChange={() => setCvError(undefined)}
      noValidate
      className="flex flex-col gap-4"
      aria-labelledby="apply-title"
    >
      <h2 id="apply-title" className="text-heading-md font-semibold">
        Postuler
      </h2>
      {formError && <Alert>{formError}</Alert>}
      <div className="grid gap-4 md:grid-cols-2">
        <TextField label="Prénom" name="firstName" required autoComplete="given-name" errors={errors.firstName} />
        <TextField label="Nom" name="lastName" required autoComplete="family-name" errors={errors.lastName} />
        <TextField label="Email" name="email" type="email" required autoComplete="email" errors={errors.email} />
        <TextField label="Téléphone (facultatif)" name="phone" type="tel" autoComplete="tel" errors={errors.phone} />
      </div>
      <TextField label="Profil LinkedIn (facultatif)" name="linkedinUrl" type="url" placeholder="https://" errors={errors.linkedinUrl} />
      <FileField
        label="CV"
        name="cv"
        required
        accept={Object.keys(ACCEPTED_CV_MIME).join(',') + ',.pdf,.docx'}
        hint="PDF ou DOCX, 20 Mo maximum."
        errors={cvError}
      />
      {/* Champ piège : invisible pour les personnes, rempli par les robots. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="website">Site web</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <label className="flex items-start gap-2 text-sm text-neutral-900">
        <input type="checkbox" name="poolConsent" value="true" className="mt-0.5 size-4 accent-brand-700" />
        <span>
          J’accepte que {job.organizationName} conserve mon profil pour me proposer d’autres postes. <span className="text-neutral-600">(facultatif)</span>
        </span>
      </label>
      <div className="rounded-md bg-neutral-50 p-4 text-sm text-neutral-700">
        <p>
          Vos données sont utilisées uniquement pour traiter votre candidature.{' '}
          <button type="button" className="font-medium text-brand-700 underline" aria-expanded={showNotice} onClick={() => setShowNotice((v) => !v)}>
            {showNotice ? 'Masquer la notice' : 'Lire la notice de confidentialité'}
          </button>
        </p>
        {showNotice && <div className="mt-3 whitespace-pre-line text-xs leading-5">{job.privacyNotice.text}</div>}
      </div>
      <div>
        <Button type="submit" loading={submitting}>
          Envoyer ma candidature
        </Button>
      </div>
    </form>
  );
}

export default function PublicJobPage() {
  const { tenantSlug, jobSlug } = useParams<{ tenantSlug: string; jobSlug: string }>();
  const job = useQuery({
    queryKey: ['careers', tenantSlug, jobSlug],
    queryFn: () => api<PublicJobDto>('GET', `/v1/public/careers/${encodeURIComponent(tenantSlug)}/jobs/${encodeURIComponent(jobSlug)}`),
    retry: false,
  });

  if (job.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (job.error) {
    const notFound = job.error instanceof ApiError && job.error.status === 404;
    return (
      <Alert title={notFound ? 'Offre introuvable' : 'Chargement impossible'}>
        {notFound ? (
          <>
            Cette offre n’est plus en ligne.{' '}
            <Link href={`/careers/${tenantSlug}`} className="underline">
              Voir les offres ouvertes
            </Link>
          </>
        ) : (
          job.error.message
        )}
      </Alert>
    );
  }

  const j = job.data;
  const salary = formatSalary(j.salaryMin, j.salaryMax, j.currency, j.salaryPeriod);
  return (
    <article className="flex flex-col gap-10">
      <header>
        <Link href={`/careers/${tenantSlug}`} className="text-sm font-medium text-brand-700 hover:underline">
          ← Toutes les offres de {j.organizationName}
        </Link>
        <h1 className="mt-3 text-display font-semibold text-neutral-950">{j.title}</h1>
        <p className="mt-2 text-neutral-700">
          {[EMPLOYMENT_TYPE_LABELS[j.employmentType], j.location, j.workplaceType ? WORKPLACE_TYPE_LABELS[j.workplaceType] : null, j.department]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {salary && <p className="tabular mt-1 font-medium text-neutral-900">{salary}</p>}
      </header>
      {j.description && <div className="whitespace-pre-line leading-7 text-neutral-900">{j.description}</div>}
      <section className="rounded-lg border border-neutral-200 p-6">
        {j.acceptingApplications ? (
          <ApplyForm job={j} tenantSlug={tenantSlug} jobSlug={jobSlug} />
        ) : (
          <Alert tone="info" title="Candidatures suspendues">
            Cette offre n’accepte pas de nouvelles candidatures pour le moment.
          </Alert>
        )}
      </section>
    </article>
  );
}
