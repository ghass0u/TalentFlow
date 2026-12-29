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
  { href: '/app/analytics', label: 'Analytics', upcoming: 'Lot 3' },
];

const SETTINGS_NAV: NavItem[] = [
  { href: '/app/settings/organization', label: 'Organisation' },
  { href: '/app/settings/members', label: 'Membres', permission: 'members.read' },
  { href: '/app/settings/email-templates', label: 'Modèles d’email', permission: 'email_templates.manage' },
];

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  if (item.upcoming) {
    return (
      <span
        className="flex h-9 items-center justify-between rounded-md px-3 text-sm text-neutral-600"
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
        'flex h-9 items-center rounded-md px-3 text-sm font-medium',
        active ? 'bg-brand-50 text-brand-900' : 'text-neutral-700 hover:bg-neutral-100',
      )}
    >
      {item.label}
    </Link>
  );
}

function TenantSwitcher({ me }: { me: MeDto }) {
  const queryClient = useQueryClient();
  if (me.tenants.length < 2) {
    return <p className="truncate px-3 text-sm font-semibold text-neutral-900">{me.tenant.name}</p>;
  }
  return (
    <div className="px-3">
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
        className="h-9 w-full rounded-md border border-neutral-300 bg-surface px-2 text-sm font-semibold"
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
        <aside className="w-64 border-r border-neutral-200 bg-surface p-4">
          <Skeleton className="h-7 w-32" />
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
  const canSeeSettings = me.permissions.includes('tenant.settings.read');

  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50">
        Aller au contenu
      </a>
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-neutral-200 bg-surface">
        <div className="px-6 py-5">
          <Logo />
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
              <p className="px-3 pb-1 text-xs font-medium text-neutral-600">Paramètres</p>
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
        <div className="border-t border-neutral-200 p-4">
          <p className="truncate text-sm font-medium text-neutral-900">{me.user.name}</p>
          <p className="truncate text-xs text-neutral-600">{ROLE_LABELS[me.role]}</p>
          <Button variant="ghost" size="sm" className="mt-2 -ml-3" onClick={logout}>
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
