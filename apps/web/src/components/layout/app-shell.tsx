'use client';

import { useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { ROLE_LABELS, type MeDto, type Permission } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { api, ApiError } from '@/lib/api';
import { useNotifications } from '@/lib/governance';
import { useMe } from '@/lib/session';
import { Logo } from './logo';

interface NavItem {
  href: string;
  label: string;
  /** Module prévu dans un lot ultérieur de la roadmap. */
  upcoming?: string;
  permission?: Permission;
  exact?: boolean;
}

const NAV: NavItem[] = [
  { href: '/app', label: 'Vue d’ensemble', exact: true },
  { href: '/app/jobs', label: 'Offres', permission: 'jobs.read' },
  { href: '/app/candidates', label: 'Candidats', permission: 'candidates.read' },
  { href: '/app/interviews', label: 'Entretiens', permission: 'interviews.read' },
  { href: '/app/analytics', label: 'Analytics', permission: 'analytics.read' },
  { href: '/app/notifications', label: 'Notifications' },
  { href: '/app/tests', label: 'Tests et fonctionnalités', permission: 'demo_guide.read' },
];

const SETTINGS_NAV: NavItem[] = [
  { href: '/app/settings/organization', label: 'Organisation', permission: 'tenant.settings.read' },
  { href: '/app/settings/members', label: 'Membres', permission: 'members.read' },
  { href: '/app/settings/email-templates', label: 'Modèles d’email', permission: 'email_templates.manage' },
  { href: '/app/settings/automations', label: 'Automatisations', permission: 'automations.manage' },
  { href: '/app/settings/privacy', label: 'Données personnelles', permission: 'privacy.read' },
  { href: '/app/settings/ai', label: 'Copilot IA', permission: 'ai.audit.read' },
  { href: '/app/settings/integrations', label: 'Intégrations', permission: 'integrations.calendar.manage' },
  { href: '/app/settings/audit', label: 'Journal d’audit', permission: 'audit.read' },
];

function UnreadCount() {
  const { data } = useNotifications();
  if (!data?.unread) return null;
  return (
    <span className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-lavender px-1.5 text-xs font-semibold text-ink">
      {data.unread > 99 ? '99+' : data.unread}
      <span className="sr-only"> non lue(s)</span>
    </span>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  if (item.upcoming) {
    return (
      <span
        className="flex h-9 items-center justify-between rounded-md px-3 text-sm text-inverse-muted"
        aria-disabled="true"
        title={`Disponible au ${item.upcoming}`}
      >
        {item.label}
        <span className="text-xs">Bientôt</span>
      </span>
    );
  }
  return (
    <Link
      href={item.href}
      aria-current={active ? 'page' : undefined}
      className={clsx(
        'relative flex h-9 items-center rounded-md px-3 text-sm font-medium',
        active
          ? 'bg-inverse-active text-inverse-text before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-lavender'
          : 'text-inverse-muted hover:bg-inverse-hover hover:text-inverse-text',
      )}
    >
      {item.label}
      {item.href === '/app/notifications' && <UnreadCount />}
    </Link>
  );
}

function TenantSwitcher({ me }: { me: MeDto }) {
  const queryClient = useQueryClient();
  if (me.tenants.length < 2) {
    return <p className="truncate px-6 text-sm font-semibold text-inverse-text">{me.tenant.name}</p>;
  }
  return (
    <div className="px-4">
      <label htmlFor="tenant-switcher" className="sr-only">
        Espace de travail
      </label>
      <select
        id="tenant-switcher"
        value={me.tenant.id}
        onChange={async (e) => {
          await api('POST', '/v1/auth/switch-tenant', { tenantId: e.target.value });
          queryClient.clear();
          window.location.assign('/app');
        }}
        className="h-9 w-full rounded-md border border-inverse-border bg-inverse-hover px-2 text-sm font-semibold text-inverse-text [&>option]:bg-surface [&>option]:text-neutral-950"
      >
        {me.tenants.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: me, error, isPending } = useMe();

  const unauthenticated = error instanceof ApiError && error.status === 401;
  useEffect(() => {
    if (unauthenticated) router.replace('/login');
  }, [unauthenticated, router]);

  if (isPending || unauthenticated) {
    return (
      <div className="flex min-h-screen">
        <aside className="surface-inverse w-64 bg-inverse px-6 py-5">
          <Logo tone="dark" height={28} />
        </aside>
        <main className="flex-1 p-8">
          <Skeleton className="h-9 w-64" />
        </main>
      </div>
    );
  }

  if (error || !me) {
    return (
      <main className="mx-auto max-w-lg p-8">
        <Alert title="Impossible de charger votre espace">{error?.message}</Alert>
        <Button className="mt-4" variant="secondary" onClick={() => window.location.reload()}>
          Réessayer
        </Button>
      </main>
    );
  }

  const logout = async () => {
    await api('POST', '/v1/auth/logout');
    queryClient.clear();
    router.replace('/login');
  };

  const visibleSettings = SETTINGS_NAV.filter((item) => !item.permission || me.permissions.includes(item.permission));
  // Section visible dès qu'un réglage est accessible (ex. « Intégrations » pour l'Interviewer).
  const canSeeSettings = visibleSettings.length > 0;

  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50">
        Aller au contenu
      </a>
      <aside className="surface-inverse sticky top-0 flex h-screen w-64 shrink-0 flex-col bg-inverse">
        <div className="px-6 pb-4 pt-6">
          <Link href="/app" className="inline-flex rounded-sm" aria-label="TalentFlow, vue d’ensemble">
            <Logo tone="dark" height={28} decorative />
          </Link>
        </div>
        <div className="pb-4">
          <TenantSwitcher me={me} />
        </div>
        <nav aria-label="Navigation principale" className="flex flex-1 flex-col gap-6 overflow-y-auto px-3">
          <ul className="flex flex-col gap-1">
            {NAV.filter((item) => !item.permission || me.permissions.includes(item.permission)).map((item) => (
              <li key={item.href}>
                <NavLink item={item} active={item.exact ? pathname === item.href : pathname.startsWith(item.href)} />
              </li>
            ))}
          </ul>
          {canSeeSettings && (
            <div>
              <p className="px-3 pb-1 text-xs font-medium text-inverse-muted">Paramètres</p>
              <ul className="flex flex-col gap-1">
                {visibleSettings.map((item) => (
                  <li key={item.href}>
                    <NavLink item={item} active={pathname.startsWith(item.href)} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </nav>
        <div className="border-t border-inverse-border p-4">
          <p className="truncate text-sm font-medium text-inverse-text">{me.user.name}</p>
          <p className="truncate text-xs text-inverse-muted">{ROLE_LABELS[me.role]}</p>
          <Button variant="inverse" size="sm" className="mt-2 -ml-3" onClick={logout}>
            Se déconnecter
          </Button>
        </div>
      </aside>
      <main id="main" className="min-w-0 flex-1 px-8 py-8">
        {children}
      </main>
    </div>
  );
}

export function PageHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <header className="mb-8 flex items-start justify-between gap-4">
      <div>
        <h1 className="text-heading-lg font-semibold text-neutral-950">{title}</h1>
        {description && <p className="mt-1 text-md text-neutral-700">{description}</p>}
      </div>
      {action}
    </header>
  );
}
