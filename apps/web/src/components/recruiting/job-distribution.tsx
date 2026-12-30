'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert, Card, Skeleton } from '@/components/ui/feedback';
import { useDistribution } from '@/lib/integrations';

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={`Copier le lien ${label}`}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      <span aria-live="polite">{copied ? 'Copié' : 'Copier'}</span>
    </Button>
  );
}

/** Diffusion de l'offre : liens suivis par canal (source des candidatures) et flux des offres publiées. */
export function JobDistributionTab({ jobId }: { jobId: string }) {
  const dist = useDistribution(jobId);
  if (dist.isPending) return <Skeleton className="h-64 w-full" />;
  if (dist.error) return <Alert>{dist.error.message}</Alert>;
  const d = dist.data;

  return (
    <div className="flex flex-col gap-6">
      {!d.published && <Alert tone="info">L’offre n’est pas publiée : les liens ne fonctionneront qu’après sa publication.</Alert>}
      <Card>
        <h2 className="text-heading-sm font-semibold">Liens de diffusion</h2>
        <p className="mt-1 text-sm text-neutral-700">
          Utilisez un lien par canal : chaque candidature arrivée par ce lien reçoit automatiquement la source correspondante.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-neutral-700">
              <tr>
                <th scope="col" className="py-2 pr-4 font-medium">Canal</th>
                <th scope="col" className="py-2 pr-4 font-medium">Lien</th>
                <th scope="col" className="py-2 pr-4 text-right font-medium">Candidatures</th>
                <th scope="col" className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {d.links.map((l) => (
                <tr key={l.channel}>
                  <td className="py-3 pr-4 align-top">
                    <span className="font-medium text-neutral-950">{l.label}</span>
                    <span className="block text-xs text-neutral-600">{l.hint}</span>
                  </td>
                  <td className="py-3 pr-4 align-top">
                    <code className="break-all text-xs text-neutral-800">{l.url}</code>
                  </td>
                  <td className="tabular py-3 pr-4 text-right align-top">{l.applications}</td>
                  <td className="py-3 align-top">
                    <CopyButton value={l.url} label={l.label} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <h2 className="text-heading-sm font-semibold">LinkedIn</h2>
        <p className="mt-1 text-sm text-neutral-700">
          LinkedIn n’accepte plus de nouveaux partenaires de publication automatique. Partagez le lien « LinkedIn » dans un post ou dans le champ « Postuler sur le site de l’entreprise » d’une offre LinkedIn. TalentFlow n’accède à aucune donnée LinkedIn : le profil reste un champ facultatif saisi par le candidat.
        </p>
      </Card>
      <Card>
        <h2 className="text-heading-sm font-semibold">Flux des offres publiées</h2>
        <p className="mt-1 text-sm text-neutral-700">
          Flux XML public de toutes les offres publiées de l’espace, pour les job boards et agrégateurs qui le lisent. Il ne contient ni salaire ni donnée interne.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <code className="break-all text-xs text-neutral-800">{d.feedUrl}</code>
          <CopyButton value={d.feedUrl} label="du flux" />
        </div>
      </Card>
    </div>
  );
}
