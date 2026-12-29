'use client';

import { useState } from 'react';
import { ANALYTICS_MIN_SAMPLE, KPI_DEFINITIONS, KPI_DEFINITIONS_VERSION, STAGE_CATEGORY_LABELS, type AnalyticsDashboardDto, type DurationStat } from '@talentflow/shared';
import { BarList } from '@/components/charts/bar-list';
import { ExportDialog } from '@/components/governance/export-dialog';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { formatDateTime } from '@/lib/format';
import { formatDays, formatPercent, useAnalytics } from '@/lib/governance';
import { hasPermission, useMe } from '@/lib/session';

const localDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA').format(d);
};

const PRESETS = [
  { value: '30', label: '30 derniers jours' },
  { value: '90', label: '90 derniers jours' },
  { value: '365', label: '12 derniers mois' },
  { value: 'custom', label: 'Période personnalisée' },
];

function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-surface p-4 shadow-sm">
      <p className="text-sm text-neutral-700">{label}</p>
      <p className="mt-1 text-heading-md font-semibold tabular-nums text-neutral-950">{value}</p>
      {hint && <p className="mt-1 text-xs text-neutral-600">{hint}</p>}
    </div>
  );
}

const durationHint = (s: DurationStat) =>
  s.insufficient ? `Échantillon insuffisant : ${s.sample} embauche(s), ${ANALYTICS_MIN_SAMPLE} minimum` : `P75 ${formatDays(s.p75)} · ${s.sample} embauche(s)`;

function Section({ title, definition, children }: { title: string; definition: string; children: React.ReactNode }) {
  return (
    <Card>
      <h2 className="text-lg font-semibold text-neutral-950">{title}</h2>
      <p className="mt-1 text-sm text-neutral-700">{definition}</p>
      <div className="mt-4">{children}</div>
    </Card>
  );
}

function Dashboard({ data }: { data: AnalyticsDashboardDto }) {
  const empty = data.newApplications === 0 && data.byStage.every((s) => s.count === 0);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatTile label="Offres ouvertes" value={String(data.activeJobs)} />
        <StatTile label="Nouvelles candidatures" value={String(data.newApplications)} hint="Sur la période" />
        <StatTile label="Entretiens à venir" value={String(data.upcomingInterviews)} />
        <StatTile label="Délai d’embauche (médiane)" value={formatDays(data.timeToHire.median)} hint={durationHint(data.timeToHire)} />
        <StatTile label="Délai de pourvoi (médiane)" value={formatDays(data.timeToFill.median)} hint={durationHint(data.timeToFill)} />
      </div>

      {empty ? (
        <EmptyState title="Aucune candidature sur cette période" description="Élargissez la période ou retirez un filtre pour afficher des statistiques." />
      ) : (
        <div className="grid gap-6 xl:grid-cols-2">
          <Section title="Entonnoir de recrutement" definition={KPI_DEFINITIONS.funnel}>
            <BarList
              caption="Candidatures ayant atteint chaque étape"
              valueHeader="Candidatures"
              data={data.funnel.map((f) => ({
                key: f.key,
                label: f.label,
                value: f.reached,
                display: String(f.reached),
                details: [{ label: 'Conversion vers l’étape suivante', value: f.insufficient ? `échantillon insuffisant (< ${ANALYTICS_MIN_SAMPLE})` : formatPercent(f.conversionToNext) }],
              }))}
            />
          </Section>

          <Section title="Temps passé par étape" definition={KPI_DEFINITIONS.timeInStage}>
            <BarList
              caption="Durée médiane par étape, en jours"
              valueHeader="Médiane"
              data={data.timeInStage.map((t) => ({
                key: t.key,
                label: t.label,
                value: t.median,
                display: t.insufficient ? `Échantillon insuffisant (${t.sample})` : formatDays(t.median),
                details: [
                  { label: '75e centile', value: formatDays(t.p75) },
                  { label: 'Sorties d’étape', value: String(t.sample) },
                ],
              }))}
            />
          </Section>

          <Section title="Candidatures en cours" definition={KPI_DEFINITIONS.byStage}>
            <BarList
              caption="Candidatures en cours par étape"
              valueHeader="Candidatures"
              data={data.byStage.map((s) => ({ key: s.category, label: STAGE_CATEGORY_LABELS[s.category], value: s.count, display: String(s.count) }))}
            />
          </Section>

          <Section title="Sources" definition={KPI_DEFINITIONS.sources}>
            {data.sources.length === 0 ? (
              <p className="text-sm text-neutral-700">Aucune candidature sur la période.</p>
            ) : (
              <table className="w-full text-sm">
                <caption className="sr-only">Candidatures par source</caption>
                <thead>
                  <tr className="border-b border-neutral-200 text-left text-neutral-600">
                    <th scope="col" className="py-2 pr-4 font-medium">
                      Source
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Candidatures
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-medium">
                      Entretien atteint
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      Embauches
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.sources.map((s) => (
                    <tr key={s.key} className="border-b border-neutral-100 last:border-0">
                      <th scope="row" className="py-2 pr-4 text-left font-normal text-neutral-900">
                        {s.label}
                      </th>
                      <td className="py-2 pr-4 text-right tabular-nums">{s.applications}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {s.reachedInterview}
                        {s.applications >= ANALYTICS_MIN_SAMPLE && <span className="text-neutral-600"> ({formatPercent(s.reachedInterview / s.applications)})</span>}
                      </td>
                      <td className="py-2 text-right tabular-nums">{s.hired}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </div>
      )}

      <details className="rounded-lg border border-neutral-200 bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-medium text-neutral-950">Définitions des indicateurs (version {KPI_DEFINITIONS_VERSION})</summary>
        <dl className="mt-3 grid gap-2">
          {Object.entries({
            'Offres ouvertes': KPI_DEFINITIONS.activeJobs,
            'Nouvelles candidatures': KPI_DEFINITIONS.newApplications,
            'Entretiens à venir': KPI_DEFINITIONS.upcomingInterviews,
            'Délai d’embauche': KPI_DEFINITIONS.timeToHire,
            'Délai de pourvoi': KPI_DEFINITIONS.timeToFill,
          }).map(([k, v]) => (
            <div key={k}>
              <dt className="font-medium text-neutral-900">{k}</dt>
              <dd className="text-neutral-700">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-neutral-600">
          Taux masqués sous {ANALYTICS_MIN_SAMPLE} candidatures. Les indicateurs décrivent des volumes et des délais agrégés, jamais la performance d’une personne. Fuseau : {data.period.timezone}. Calculé le{' '}
          {formatDateTime(data.generatedAt)}.
        </p>
      </details>
    </div>
  );
}

/** Dashboard de recrutement (US-09.1) et export (US-09.2). */
export default function AnalyticsPage() {
  const { data: me } = useMe();
  const [preset, setPreset] = useState('90');
  const [custom, setCustom] = useState({ from: localDate(-90), to: localDate() });
  const [jobId, setJobId] = useState('');
  const [department, setDepartment] = useState('');
  const [exporting, setExporting] = useState(false);

  const period = preset === 'custom' ? custom : { from: localDate(-Number(preset)), to: localDate() };
  const params: Record<string, string> = { ...period, ...(jobId ? { jobId } : {}), ...(department ? { department } : {}) };
  const query = useAnalytics(params);
  const options = query.data?.options;

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Volumes, conversion et délais de recrutement sur votre périmètre."
        action={hasPermission(me, 'exports.create') ? <Button variant="secondary" onClick={() => setExporting(true)}>Exporter en CSV</Button> : undefined}
      />
      <div className="mb-6 flex flex-wrap items-end gap-4" role="search" aria-label="Filtres du dashboard">
        <div className="w-52">
          <SelectField label="Période" name="preset" value={preset} onChange={(e) => setPreset(e.target.value)} options={PRESETS} />
        </div>
        {preset === 'custom' && (
          <>
            <TextField label="Du" name="from" type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            <TextField label="Au" name="to" type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
          </>
        )}
        <div className="w-64">
          <SelectField label="Offre" name="jobId" value={jobId} onChange={(e) => setJobId(e.target.value)} options={[{ value: '', label: 'Toutes les offres' }, ...(options?.jobs ?? []).map((j) => ({ value: j.id, label: j.title }))]} />
        </div>
        <div className="w-52">
          <SelectField label="Équipe" name="department" value={department} onChange={(e) => setDepartment(e.target.value)} options={[{ value: '', label: 'Toutes les équipes' }, ...(options?.departments ?? []).map((d) => ({ value: d, label: d }))]} />
        </div>
        {(jobId || department || preset !== '90') && (
          <Button
            variant="ghost"
            onClick={() => {
              setPreset('90');
              setJobId('');
              setDepartment('');
            }}
          >
            Réinitialiser
          </Button>
        )}
      </div>

      {query.isPending ? (
        <div className="grid gap-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : query.error ? (
        <Alert title="Impossible de charger les statistiques">{query.error.message}</Alert>
      ) : (
        <div aria-busy={query.isFetching || undefined}>
          <Dashboard data={query.data} />
        </div>
      )}
      {exporting && <ExportDialog open onClose={() => setExporting(false)} defaults={{ ...period, jobId }} jobs={options?.jobs ?? []} />}
    </>
  );
}
