'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { MISSING_NOTICE_POLICIES, MISSING_NOTICE_POLICY_LABELS, type AiSettingsDto, type MissingNoticePolicy } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { aiKeys, useAiAudit, useAiSettings } from '@/lib/copilot';
import { formatDate, formatDateTime } from '@/lib/format';
import { govKeys } from '@/lib/governance';
import { hasPermission, useMe } from '@/lib/session';

function metadataSummary(meta: Record<string, unknown>) {
  return Object.entries(meta)
    .filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
    .slice(0, 4)
    .map(([k, v]) => `${k} : ${String(v)}`)
    .join(' · ');
}

function SettingsCard({ settings, canManage }: { settings: AiSettingsDto; canManage: boolean }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [policy, setPolicy] = useState<MissingNoticePolicy>(settings.missingNoticePolicy);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setEnabled(settings.enabled);
    setPolicy(settings.missingNoticePolicy);
  }, [settings.version, settings.enabled, settings.missingNoticePolicy]);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: aiKeys.settings });
    qc.invalidateQueries({ queryKey: ['ai', 'audit'] });
  };
  const save = useMutation({
    mutationFn: () => api<AiSettingsDto>('PUT', '/v1/ai/settings', { expectedVersion: settings.version, enabled, missingNoticePolicy: policy }),
    onSuccess: () => {
      setError(null);
      setSaved(true);
      refresh();
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur inattendue'),
  });
  const notice = useMutation({
    mutationFn: () => api('POST', '/v1/ai/settings/notice'),
    onSuccess: () => {
      setError(null);
      refresh();
      qc.invalidateQueries({ queryKey: govKeys.notice });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Erreur inattendue'),
  });
  const dirty = enabled !== settings.enabled || policy !== settings.missingNoticePolicy;

  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Activation</h2>
      <div className="mt-4 flex flex-col gap-5">
        <div className="rounded-md border border-neutral-200 px-4 py-3">
          <p className="text-sm font-medium text-neutral-950">Information des candidats</p>
          {settings.aiNoticeVersion ? (
            <p className="mt-1 text-sm text-neutral-800">La mention IA figure dans la notice depuis la version {settings.aiNoticeVersion}.</p>
          ) : (
            <>
              <p className="mt-1 text-sm text-neutral-800">
                Avant l’activation, la notice d’information doit expliquer l’usage du Copilot. La publication ajoute un paragraphe standard dans une nouvelle version de la notice.
              </p>
              {canManage && (
                <Button className="mt-3" variant="secondary" onClick={() => notice.mutate()} loading={notice.isPending}>
                  Publier la mention IA dans la notice
                </Button>
              )}
            </>
          )}
        </div>
        <label className="flex items-start gap-2 text-sm text-neutral-900">
          <input type="checkbox" className="mt-0.5 size-4" disabled={!canManage} checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>
            Activer le Copilot IA pour l’espace
            <span className="block text-xs text-neutral-700">Lecture assistée des dossiers, guides d’entretien et brouillons de refus. Toujours avec une revue humaine.</span>
          </span>
        </label>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-neutral-900">Si un candidat n’a pas encore reçu la mention IA</legend>
          <div className="flex flex-col gap-1">
            {MISSING_NOTICE_POLICIES.map((p) => (
              <label key={p} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-neutral-100">
                <input type="radio" name="policy" className="size-4 accent-brand-700" disabled={!canManage} checked={policy === p} onChange={() => setPolicy(p)} />
                {MISSING_NOTICE_POLICY_LABELS[p]}
              </label>
            ))}
          </div>
        </fieldset>
        {error && <Alert>{error}</Alert>}
        {saved && !dirty && <Alert tone="success">Paramètres enregistrés.</Alert>}
        {canManage && (
          <div>
            <Button onClick={() => save.mutate()} disabled={!dirty} loading={save.isPending}>
              Enregistrer
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function ModelCard({ settings }: { settings: AiSettingsDto }) {
  const m = settings.model;
  const rows: [string, string][] = [
    ['Fournisseur', m.provider],
    ['Modèle', `${m.modelId} ${m.version}`],
    ['Région de traitement', m.region],
    ['Approuvé le', formatDate(m.approvedAt)],
    ['Suite d’évaluation', m.evaluationSuite],
    ['Prompts', `${m.promptVersions.screening} · ${m.promptVersions.guide} · ${m.promptVersions.rejection}`],
  ];
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-heading-sm font-semibold">Modèle approuvé</h2>
        {m.simulated && <Badge tone="info">Simulé : aucun appel externe</Badge>}
      </div>
      <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-neutral-600">{k}</dt>
            <dd className="text-neutral-950">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-neutral-700">
        Les noms, emails et téléphones sont remplacés par des marqueurs avant l’analyse. Chaque sortie est vérifiée côté serveur : pas de score ni de classement, citations retrouvées dans le document, pas d’inférence sur une caractéristique protégée.
      </p>
    </Card>
  );
}

function AuditCard() {
  const audit = useAiAudit({});
  return (
    <Card className="p-0">
      <h2 className="px-6 pt-6 text-heading-sm font-semibold">Journal du Copilot</h2>
      <p className="px-6 pt-1 text-sm text-neutral-700">Analyses, revues, guides, brouillons et paramètres, avec les versions de modèle et de prompt.</p>
      <div className="mt-4">
        {audit.isPending ? (
          <div className="p-6">
            <Skeleton className="h-40 w-full" />
          </div>
        ) : audit.error ? (
          <div className="p-6">
            <Alert>{audit.error.message}</Alert>
          </div>
        ) : audit.data.items.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Aucun événement" description="Les actions du Copilot apparaîtront ici." />
          </div>
        ) : (
          <table className="w-full text-sm">
            <caption className="sr-only">Événements du Copilot</caption>
            <thead>
              <tr className="border-b border-neutral-200 text-left text-neutral-600">
                <th scope="col" className="px-6 py-3 font-medium">Date</th>
                <th scope="col" className="px-3 py-3 font-medium">Action</th>
                <th scope="col" className="px-3 py-3 font-medium">Auteur</th>
                <th scope="col" className="px-6 py-3 font-medium">Détails</th>
              </tr>
            </thead>
            <tbody>
              {audit.data.items.map((e) => (
                <tr key={e.id} className="border-b border-neutral-100 align-top last:border-0">
                  <td className="whitespace-nowrap px-6 py-3 tabular-nums text-neutral-700">{formatDateTime(e.createdAt)}</td>
                  <td className="px-3 py-3 font-medium text-neutral-950">{e.label}</td>
                  <td className="px-3 py-3 text-neutral-900">{e.actor?.name ?? 'Système'}</td>
                  <td className="break-all px-6 py-3 text-xs text-neutral-700">{metadataSummary(e.metadata)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

/** Paramètres du Copilot IA : activation, information des candidats, modèle, journal. */
export default function AiSettingsPage() {
  const { data: me } = useMe();
  const settings = useAiSettings();
  const canManage = hasPermission(me, 'ai.settings.manage');
  return (
    <>
      <PageHeader title="Copilot IA" description="Assistant de lecture et de rédaction. Il ne note pas, ne classe pas et ne décide pas : chaque résultat est relu par une personne." />
      {settings.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : settings.error ? (
        <Alert>{settings.error.message}</Alert>
      ) : (
        <div className="flex flex-col gap-6">
          <SettingsCard settings={settings.data} canManage={canManage} />
          <ModelCard settings={settings.data} />
          {hasPermission(me, 'ai.audit.read') && <AuditCard />}
        </div>
      )}
    </>
  );
}
