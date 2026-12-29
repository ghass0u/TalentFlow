'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { EMPLOYMENT_TYPE_LABELS, WORKPLACE_TYPE_LABELS, type CareersPageDto } from '@talentflow/shared';
import { Alert, EmptyState, Skeleton } from '@/components/ui/feedback';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';

export default function CareersPage() {
  const { tenantSlug } = useParams<{ tenantSlug: string }>();
  const page = useQuery({
    queryKey: ['careers', tenantSlug],
    queryFn: () => api<CareersPageDto>('GET', `/v1/public/careers/${encodeURIComponent(tenantSlug)}`),
    retry: false,
  });

  if (page.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (page.error) {
    return (
      <Alert title={page.error instanceof ApiError && page.error.status === 404 ? 'Page introuvable' : 'Chargement impossible'}>
        {page.error instanceof ApiError && page.error.status === 404 ? 'Cette page carrière n’existe pas.' : page.error.message}
      </Alert>
    );
  }

  const { organizationName, jobs } = page.data;
  return (
    <>
      <header className="mb-10">
        <p className="text-sm font-medium text-brand-700">Carrières</p>
        <h1 className="mt-1 text-display font-semibold text-neutral-950">Rejoindre {organizationName}</h1>
        <p className="mt-2 text-neutral-700">
          {jobs.length === 0 ? 'Aucun poste ouvert pour le moment.' : `${jobs.length} poste${jobs.length > 1 ? 's' : ''} ouvert${jobs.length > 1 ? 's' : ''}.`}
        </p>
      </header>
      {jobs.length === 0 ? (
        <EmptyState title="Aucune offre en ligne" description="Revenez bientôt : les nouvelles offres seront publiées ici." />
      ) : (
        <ul className="flex flex-col gap-3">
          {jobs.map((j) => (
            <li key={j.slug}>
              <Link
                href={`/careers/${tenantSlug}/${j.slug}`}
                className="block rounded-lg border border-neutral-200 p-5 transition-shadow hover:border-brand-600 hover:shadow-md focus-visible:border-brand-600"
              >
                <h2 className="text-heading-sm font-semibold text-neutral-950">{j.title}</h2>
                <p className="mt-1 text-sm text-neutral-700">
                  {[
                    EMPLOYMENT_TYPE_LABELS[j.employmentType],
                    j.location,
                    j.workplaceType ? WORKPLACE_TYPE_LABELS[j.workplaceType] : null,
                    j.department,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {j.publishedAt && <p className="mt-2 text-xs text-neutral-600">Publiée le {formatDate(j.publishedAt)}</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
