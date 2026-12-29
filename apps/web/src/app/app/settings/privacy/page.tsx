'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArchiveTab } from '@/components/governance/privacy/archive';
import { NoticeTab } from '@/components/governance/privacy/notice';
import { PrivacyOverview } from '@/components/governance/privacy/overview';
import { RequestsTab } from '@/components/governance/privacy/requests';
import { RetentionSettings, RetentionTasks } from '@/components/governance/privacy/retention';
import { PageHeader } from '@/components/layout/app-shell';
import { usePrivacyOverview } from '@/lib/governance';
import { hasPermission, useMe } from '@/lib/session';

const TABS = [
  { key: 'overview', label: 'Vue d’ensemble' },
  { key: 'notice', label: 'Notice' },
  { key: 'retention', label: 'Conservation' },
  { key: 'tasks', label: 'Échéances', manage: true },
  { key: 'requests', label: 'Demandes de droits' },
  { key: 'archive', label: 'Archives', manage: true },
] as const;

/** Conformité RGPD (EP-11) : information, conservation, droits, archive. */
export default function PrivacyPage() {
  const { data: me } = useMe();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canManage = hasPermission(me, 'privacy.manage');
  const overview = usePrivacyOverview();
  const tabs = TABS.filter((t) => !('manage' in t) || canManage);
  const tab = tabs.find((t) => t.key === params.get('tab'))?.key ?? 'overview';
  const badge = (key: string) => (key === 'tasks' ? overview.data?.counts.pendingTasks : key === 'requests' ? overview.data?.counts.openRequests : 0) ?? 0;

  return (
    <>
      <PageHeader title="Données personnelles" description="Information des candidats, durées de conservation et exercice des droits (RGPD)." />
      <div role="tablist" aria-label="Rubriques" className="mb-6 flex flex-wrap gap-1 border-b border-neutral-200">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => router.replace(`${pathname}?tab=${t.key}`)}
            className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium ${tab === t.key ? 'border-primary text-neutral-950' : 'border-transparent text-neutral-700 hover:text-neutral-950'}`}
          >
            {t.label}
            {badge(t.key) > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-warning-100 px-1.5 text-xs font-semibold text-warning-800">{badge(t.key)}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === 'overview' && <PrivacyOverview />}
        {tab === 'notice' && <NoticeTab canManage={canManage} />}
        {tab === 'retention' && <RetentionSettings canManage={canManage} />}
        {tab === 'tasks' && <RetentionTasks />}
        {tab === 'requests' && <RequestsTab canManage={canManage} />}
        {tab === 'archive' && <ArchiveTab />}
      </div>
    </>
  );
}
