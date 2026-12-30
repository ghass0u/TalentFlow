'use client';

import { useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, EmptyState } from '@/components/ui/feedback';
import { api, ApiError } from '@/lib/api';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@/lib/demo-accounts';
import { hasPermission, useMe } from '@/lib/session';
import { GUIDE_PAGES, GUIDE_SECTIONS, type GuideAccount, type GuideFeature } from '@/lib/test-guide';

const ACCOUNT_LABELS: Record<GuideAccount, string> = {
  admin: 'Sophie · Admin',
  recruiter: 'Karim · Recruteur',
  hiring_manager: 'Julie · Hiring Manager',
  interviewer: 'Thomas · Interviewer',
  public: 'Sans connexion',
};

const isDev = process.env.NODE_ENV === 'development';

/** Guide de test : chaque page et fonctionnalité de l'espace de démo, avec la marche à suivre. */
export default function TestsPage() {
  const me = useMe();
  if (!me.data) return null;
  if (!hasPermission(me.data, 'demo_guide.read')) {
    return (
      <>
        <PageHeader title="Tests et fonctionnalités" />
        <Alert tone="info">Cette page est réservée aux administrateurs de l’espace.</Alert>
      </>
    );
  }
  return <TestsGuide />;
}

function TestsGuide() {
  const me = useMe();
  const [account, setAccount] = useState<GuideAccount | 'all'>('all');
  const [query, setQuery] = useState('');

  const sections = useMemo(() => {
    const q = normalize(query.trim());
    return GUIDE_SECTIONS.map((s) => ({
      ...s,
      features: s.features.filter(
        (f) =>
          (account === 'all' || f.account === account) &&
          (!q || normalize([f.title, f.hrefLabel, f.expected, ...f.steps, ...(f.checks ?? [])].join(' ')).includes(q)),
      ),
    })).filter((s) => s.features.length > 0);
  }, [account, query]);

  const total = GUIDE_SECTIONS.reduce((n, s) => n + s.features.length, 0);
  const shown = sections.reduce((n, s) => n + s.features.length, 0);
  const myRole = me.data?.role as GuideAccount | undefined;

  return (
    <>
      <PageHeader
        title="Tests et fonctionnalités"
        description={`Les ${total} fonctionnalités de TalentFlow, avec le compte à utiliser, les étapes et le résultat attendu.`}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-6">
          <div className="flex flex-wrap items-end gap-4">
            <label className="flex min-w-60 flex-1 flex-col gap-1 text-sm font-medium text-neutral-900">
              Rechercher
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Proposition, agenda, export…"
                className="h-10 rounded-md border border-neutral-300 bg-white px-3 text-sm font-normal"
              />
            </label>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-sm font-medium text-neutral-900">Compte</legend>
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'admin', 'recruiter', 'hiring_manager', 'interviewer', 'public'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={account === k}
                    onClick={() => setAccount(k)}
                    className={clsx(
                      'h-8 rounded-full border px-3 text-xs font-medium',
                      account === k ? 'border-primary bg-primary text-white' : 'border-neutral-300 bg-white text-neutral-800 hover:bg-neutral-100',
                    )}
                  >
                    {k === 'all' ? 'Tous' : ACCOUNT_LABELS[k].split(' · ')[0]}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          <p className="text-sm text-neutral-700" aria-live="polite">
            {shown === total ? `${total} fonctionnalités` : `${shown} fonctionnalité(s) sur ${total}`}
          </p>

          {sections.length === 0 ? (
            <EmptyState
              title="Aucune fonctionnalité ne correspond"
              description="Modifiez la recherche ou choisissez un autre compte."
              action={
                <Button variant="secondary" onClick={() => { setQuery(''); setAccount('all'); }}>
                  Tout afficher
                </Button>
              }
            />
          ) : (
            sections.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-title`} className="scroll-mt-6 space-y-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 id={`${s.id}-title`} className="text-heading-sm font-semibold text-neutral-950">
                      {s.title}
                    </h2>
                    <Badge tone="brand">{s.lot}</Badge>
                  </div>
                  <p className="mt-0.5 text-sm text-neutral-700">{s.description}</p>
                </div>
                <ul className="space-y-3">
                  {s.features.map((f) => (
                    <li key={f.id}>
                      <FeatureCard feature={f} isMine={f.account === myRole} />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}

          <section aria-labelledby="pages-title" id="pages" className="scroll-mt-6 space-y-3">
            <h2 id="pages-title" className="text-heading-sm font-semibold text-neutral-950">
              Toutes les pages
            </h2>
            <Card className="overflow-x-auto p-0">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Pages de l’application, accès et contenu</caption>
                <thead className="border-b border-neutral-200 text-xs text-neutral-700">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Page</th>
                    <th scope="col" className="px-4 py-2 font-medium">Accès</th>
                    <th scope="col" className="px-4 py-2 font-medium">Contenu</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {GUIDE_PAGES.map((p) => (
                    <tr key={p.path}>
                      <td className="px-4 py-2 align-top">
                        {p.path.includes('…') || p.path.startsWith('/simulated') || p.path === '/invitations/accept' ? (
                          <span className="font-medium text-neutral-950">{p.title}</span>
                        ) : (
                          <Link href={p.path} className="font-medium text-primary underline underline-offset-2 hover:decoration-2">
                            {p.title}
                          </Link>
                        )}
                        <span className="block font-mono text-xs text-neutral-600">{p.path}</span>
                      </td>
                      <td className="px-4 py-2 align-top text-neutral-800">{p.who}</td>
                      <td className="px-4 py-2 align-top text-neutral-800">{p.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </section>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <AccountsCard currentEmail={me.data?.user.email} />
          <Card>
            <h2 className="text-sm font-semibold text-neutral-950">Sommaire</h2>
            <ul className="mt-2 space-y-1 text-sm">
              {GUIDE_SECTIONS.map((s) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} className="text-primary underline underline-offset-2 hover:decoration-2">
                    {s.title}
                  </a>{' '}
                  <span className="text-xs text-neutral-600">({s.features.length})</span>
                </li>
              ))}
              <li>
                <a href="#pages" className="text-primary underline underline-offset-2 hover:decoration-2">
                  Toutes les pages
                </a>
              </li>
            </ul>
          </Card>
          <Card>
            <h2 className="text-sm font-semibold text-neutral-950">Outils utiles</h2>
            <ul className="mt-2 space-y-2 text-sm text-neutral-800">
              <li>
                <a href="http://localhost:8025" target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2 hover:decoration-2">
                  Mailpit
                </a>{' '}
                : tous les emails envoyés (invitations, .ics, réponses aux candidats).
              </li>
              <li>
                <code className="rounded bg-neutral-100 px-1 text-xs">pnpm db:fresh</code> : remet l’espace de démo dans son état initial.
              </li>
              <li>Les fournisseurs (agendas, Slack, IA) sont simulés : aucun compte réel n’est utilisé.</li>
            </ul>
          </Card>
        </aside>
      </div>
    </>
  );
}

function FeatureCard({ feature: f, isMine }: { feature: GuideFeature; isMine: boolean }) {
  const external = f.href.startsWith('http');
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-base font-semibold text-neutral-950">{f.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={f.account === 'public' ? 'neutral' : 'info'}>{ACCOUNT_LABELS[f.account]}</Badge>
          {isMine && <Badge tone="success">Votre compte actuel</Badge>}
        </div>
      </div>
      <p className="mt-1 text-sm text-neutral-700">
        Où :{' '}
        {external ? (
          <a href={f.href} target="_blank" rel="noreferrer" className="font-medium text-primary underline underline-offset-2 hover:decoration-2">
            {f.hrefLabel}
          </a>
        ) : (
          <Link href={f.href} className="font-medium text-primary underline underline-offset-2 hover:decoration-2">
            {f.hrefLabel}
          </Link>
        )}
      </p>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">Étapes</h4>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-neutral-900">
            {f.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">Résultat attendu</h4>
          <p className="mt-1 text-sm text-neutral-900">{f.expected}</p>
          {f.checks && (
            <>
              <h4 className="mt-3 text-xs font-semibold uppercase tracking-wide text-neutral-600">À vérifier aussi</h4>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-neutral-900">
                {f.checks.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

/** Changement de compte de démo (développement uniquement), via la connexion normale de l'API. */
function AccountsCard({ currentEmail }: { currentEmail?: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const switchTo = async (email: string) => {
    setPending(email);
    setError(null);
    try {
      await api('POST', '/v1/auth/logout');
      await api('POST', '/v1/auth/login', { email, password: DEMO_PASSWORD });
      // La page est réservée à l'Admin : on repart de la vue d'ensemble avec le nouveau compte.
      queryClient.clear();
      router.replace('/app');
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? 'Compte de démo introuvable : lancez « pnpm db:seed ».'
          : 'Changement de compte impossible. Réessayez depuis la page de connexion.',
      );
      if (err instanceof ApiError && err.status === 401) router.replace('/login');
    } finally {
      setPending(null);
    }
  };

  return (
    <Card>
      <h2 className="text-sm font-semibold text-neutral-950">Comptes de démo</h2>
      <p className="mt-1 text-xs text-neutral-700">Les autres comptes n’ont pas accès à cette page : revenez avec Sophie depuis la page de connexion.</p>
      <p className="mt-1 text-xs text-neutral-700">
        Mot de passe commun : <code className="rounded bg-neutral-100 px-1">{DEMO_PASSWORD}</code>
      </p>
      {error && (
        <div className="mt-2">
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      <ul className="mt-3 space-y-2">
        {DEMO_ACCOUNTS.map((a) => {
          const current = a.email === currentEmail;
          return (
            <li key={a.email} className="flex items-center justify-between gap-2">
              <div className="min-w-0 text-sm">
                <span className="block font-medium text-neutral-950">{a.name}</span>
                <span className="block truncate text-xs text-neutral-700">
                  {a.label} · {a.email}
                </span>
              </div>
              {current ? (
                <Badge tone="success">Connecté·e</Badge>
              ) : isDev ? (
                <Button size="sm" variant="secondary" loading={pending === a.email} disabled={pending !== null} onClick={() => switchTo(a.email)}>
                  Utiliser
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function normalize(s: string) {
  return s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}
