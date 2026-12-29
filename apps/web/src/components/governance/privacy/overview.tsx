'use client';

import Link from 'next/link';
import { Alert, Card, Skeleton } from '@/components/ui/feedback';
import { formatDate, formatDateTime } from '@/lib/format';
import { usePrivacyOverview } from '@/lib/governance';

const SUMMARY_LABELS: Record<string, string> = {
  applicationsArchived: 'Candidatures archivées',
  candidatesArchived: 'Profils archivés',
  poolScheduled: 'Échéances de vivier fixées',
  tasksCreated: 'Nouvelles échéances à traiter',
  anonymized: 'Profils anonymisés',
  skippedLegalHold: 'Purges suspendues (gel légal)',
};

function Count({ label, value, tone }: { label: string; value: number; tone?: 'warning' }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-surface p-4">
      <p className="text-sm text-neutral-700">{label}</p>
      <p className={`mt-1 text-heading-sm font-semibold tabular-nums ${tone === 'warning' && value > 0 ? 'text-warning-800' : 'text-neutral-950'}`}>{value}</p>
    </div>
  );
}

export function PrivacyOverview() {
  const q = usePrivacyOverview();
  if (q.isPending) return <Skeleton className="h-64 w-full" />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const { counts, toInform, legalHolds, lastRun } = q.data;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-3 xl:grid-cols-6">
        <Count label="Profils en base active" value={counts.active} />
        <Count label="Dont en vivier" value={counts.pool} />
        <Count label="Archivés (accès restreint)" value={counts.archived} />
        <Count label="Anonymisés" value={counts.anonymized} />
        <Count label="Demandes en cours" value={counts.openRequests} tone="warning" />
        <Count label="Échéances à traiter" value={counts.pendingTasks} tone="warning" />
      </div>
      {counts.overdueRequests > 0 && <Alert tone="warning">{counts.overdueRequests} demande(s) de droits dépassent le délai de réponse.</Alert>}

      <Card>
        <h2 className="text-lg font-semibold text-neutral-950">Candidats à informer</h2>
        <p className="mt-1 text-sm text-neutral-700">
          Profils collectés sans passer par la page carrière (ajout manuel, cooptation…) : la notice doit leur être transmise dans un délai d’un mois. {counts.overdueToInform > 0 && <strong>{counts.overdueToInform} en retard.</strong>}
        </p>
        {toInform.length === 0 ? (
          <p className="mt-4 text-sm text-neutral-700">Tous les candidats ont été informés.</p>
        ) : (
          <ul className="mt-4 divide-y divide-neutral-100 text-sm">
            {toInform.slice(0, 10).map((c) => (
              <li key={c.candidateId} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/app/candidates/${c.candidateId}`} className="font-medium text-brand-700 hover:underline">
                  {c.name}
                </Link>
                <span className={c.overdue ? 'font-medium text-warning-800' : 'text-neutral-600'}>
                  {c.overdue ? 'En retard · ' : ''}avant le {formatDate(c.dueAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="text-lg font-semibold text-neutral-950">Gels légaux</h2>
          <p className="mt-1 text-sm text-neutral-700">Dossiers conservés malgré l’échéance (litige, contrôle).</p>
          {legalHolds.length === 0 ? (
            <p className="mt-4 text-sm text-neutral-700">Aucun gel légal en cours.</p>
          ) : (
            <ul className="mt-4 divide-y divide-neutral-100 text-sm">
              {legalHolds.map((h) => (
                <li key={h.candidateId} className="py-2">
                  <p className="font-medium text-neutral-950">{h.name}</p>
                  <p className="text-neutral-700">
                    {h.reason} · depuis le {formatDate(h.since)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="text-lg font-semibold text-neutral-950">Dernier traitement de conservation</h2>
          {lastRun ? (
            <>
              <p className="mt-1 text-sm text-neutral-700">Exécuté le {formatDateTime(lastRun.at)}.</p>
              <ul className="mt-3 text-sm text-neutral-900">
                {Object.entries(lastRun.summary)
                  .filter(([, v]) => v > 0)
                  .map(([k, v]) => (
                    <li key={k}>
                      {SUMMARY_LABELS[k] ?? k} : <span className="tabular-nums">{v}</span>
                    </li>
                  ))}
              </ul>
            </>
          ) : (
            <p className="mt-1 text-sm text-neutral-700">Le traitement quotidien n’a pas encore été exécuté.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
