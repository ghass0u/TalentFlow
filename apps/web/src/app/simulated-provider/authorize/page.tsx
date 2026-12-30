'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { INTEGRATION_PROVIDERS, PROVIDER_INFO, type IntegrationProvider } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/feedback';
import { TextField } from '@/components/ui/field';
import { api } from '@/lib/api';
import { useMe } from '@/lib/session';

/**
 * Écran d'autorisation du fournisseur simulé (Lot 4). Il remplace, en local,
 * l'écran de consentement d'un vrai fournisseur : volontairement neutre, il
 * n'imite l'interface d'aucun service réel.
 */
function Authorize() {
  const params = useSearchParams();
  const me = useMe();
  const provider = params.get('provider') as IntegrationProvider | null;
  const valid = provider && (INTEGRATION_PROVIDERS as readonly string[]).includes(provider);
  const [account, setAccount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<'approve' | 'deny' | null>(null);
  useEffect(() => {
    if (me.data && !account) setAccount(provider === 'slack' ? me.data.tenant.name : me.data.user.email);
  }, [me.data, provider, account]);

  if (!valid) return <Alert title="Demande invalide">Fournisseur inconnu.</Alert>;
  const info = PROVIDER_INFO[provider];
  const requested = (params.get('scope') ?? '').split(' ').filter(Boolean);

  const decide = async (decision: 'approve' | 'deny') => {
    setPending(decision);
    setError(null);
    try {
      const { redirectUrl } = await api<{ redirectUrl: string }>('POST', '/v1/simulated-provider/authorize', {
        provider,
        state: params.get('state') ?? '',
        redirectUri: params.get('redirect_uri') ?? '',
        scope: params.get('scope') ?? '',
        codeChallenge: params.get('code_challenge') ?? '',
        decision,
        account: account.trim() || 'compte-simule',
      });
      window.location.assign(redirectUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erreur inattendue');
      setPending(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="warning">Fournisseur simulé</Badge>
        <span className="text-sm text-neutral-700">Aucun service externe n’est contacté.</span>
      </div>
      <div>
        <h1 className="text-heading-md font-semibold text-neutral-950">Autoriser TalentFlow ({info.label})</h1>
        <p className="mt-1 text-sm text-neutral-700">
          Cet écran tient la place de celui du fournisseur. TalentFlow demande les droits suivants, et seulement ceux-là :
        </p>
      </div>
      <ul className="flex flex-col gap-2 text-sm">
        {info.scopes
          .filter((s) => s.scope.split(' ').every((x) => requested.includes(x)))
          .map((s) => (
            <li key={s.scope} className="rounded-md border border-neutral-200 px-3 py-2">
              <span className="block text-neutral-950">{s.purpose}</span>
              <code className="text-xs text-neutral-600">{s.scope}</code>
            </li>
          ))}
      </ul>
      <TextField
        label={provider === 'slack' ? 'Espace de travail simulé' : 'Compte simulé'}
        name="account"
        value={account}
        onChange={(e) => setAccount(e.target.value)}
        hint="Identifiant affiché dans TalentFlow pour cette connexion."
      />
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={() => decide('deny')} loading={pending === 'deny'} disabled={pending !== null}>
          Refuser
        </Button>
        <Button onClick={() => decide('approve')} loading={pending === 'approve'} disabled={pending !== null}>
          Autoriser
        </Button>
      </div>
    </div>
  );
}

export default function SimulatedAuthorizePage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-12">
      <div className="w-full max-w-[520px] rounded-lg border border-neutral-200 bg-surface p-8 shadow-sm">
        <Suspense fallback={null}>
          <Authorize />
        </Suspense>
      </div>
    </main>
  );
}
