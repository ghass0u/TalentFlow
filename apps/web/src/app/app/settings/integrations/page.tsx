'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  CALENDAR_PROVIDERS,
  CONNECTION_STATUS_LABELS,
  PROVIDER_ERROR_MESSAGES,
  PROVIDER_INFO,
  SIMULATED_FAULT_LABELS,
  SIMULATED_FAULTS,
  SLACK_DELIVERY_STATUS_LABELS,
  SLACK_EVENT_LABELS,
  SLACK_EVENTS,
  type ConnectionStatus,
  type IntegrationConnectionDto,
  type IntegrationProvider,
  type SimulatedFault,
  type SlackEvent,
} from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField } from '@/components/ui/field';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { integrationKeys, startConnect, useCalendarIntegration, useSlackIntegration } from '@/lib/integrations';
import { hasPermission, useMe } from '@/lib/session';

const STATUS_TONE: Record<ConnectionStatus, 'success' | 'warning' | 'danger' | 'neutral'> = {
  active: 'success',
  expired: 'warning',
  error: 'warning',
  revoked: 'neutral',
};

const RESULT_MESSAGES: Record<string, { tone: 'success' | 'info' | 'danger'; text: string }> = {
  connected: { tone: 'success', text: 'Connexion établie.' },
  denied: { tone: 'info', text: 'Autorisation refusée chez le fournisseur : rien n’a été connecté.' },
  error: { tone: 'danger', text: 'La connexion n’a pas pu aboutir. Réessayez depuis cette page.' },
};

const message = (e: unknown) => (e instanceof Error ? e.message : 'Erreur inattendue');

function Scopes({ provider }: { provider: IntegrationProvider }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium text-neutral-900">Droits demandés ({PROVIDER_INFO[provider].scopes.length})</summary>
      <ul className="mt-2 flex flex-col gap-1 text-neutral-800">
        {PROVIDER_INFO[provider].scopes.map((s) => (
          <li key={s.scope}>
            <code className="rounded bg-neutral-100 px-1 text-xs">{s.scope}</code> : {s.purpose}
          </li>
        ))}
      </ul>
    </details>
  );
}

function DisconnectDialog({ connection, onClose, onDone, extra }: { connection: IntegrationConnectionDto; onClose: () => void; onDone: () => void; extra: string }) {
  const [error, setError] = useState<string | null>(null);
  const disconnect = useMutation({
    mutationFn: () => api('DELETE', `/v1/integrations/${connection.id}`),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (e) => setError(message(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Déconnecter ${PROVIDER_INFO[connection.provider].label}`}>
      <div className="flex flex-col gap-4 text-sm text-neutral-800">
        <p>L’accès est révoqué chez le fournisseur et les jetons sont effacés de TalentFlow. {extra}</p>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button variant="danger" onClick={() => disconnect.mutate()} loading={disconnect.isPending}>
            Déconnecter
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Outil de test du fournisseur simulé : provoquer une panne sans service réel. */
function FaultPanel({ connection, faults, onChange }: { connection: IntegrationConnectionDto; faults: readonly SimulatedFault[]; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const set = useMutation({
    mutationFn: (fault: SimulatedFault) => api('POST', `/v1/integrations/${connection.id}/simulated-fault`, { fault }),
    onSuccess: onChange,
    onError: (e) => setError(message(e)),
  });
  return (
    <details className="rounded-md border border-dashed border-neutral-300 px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium text-neutral-900">Fournisseur simulé : tester une panne</summary>
      <p className="mt-2 text-neutral-700">Le fournisseur est simulé en local. Choisissez une panne pour voir comment TalentFlow réagit ; l’entretien et les données restent toujours dans l’ATS.</p>
      <div className="mt-3 max-w-sm">
        <SelectField
          label="Panne simulée"
          name="fault"
          value={connection.simulatedFault}
          onChange={(e) => set.mutate(e.target.value as SimulatedFault)}
          options={faults.map((f) => ({ value: f, label: SIMULATED_FAULT_LABELS[f] }))}
        />
      </div>
      {error && <Alert>{error}</Alert>}
    </details>
  );
}

function ConnectionHeader({ connection }: { connection: IntegrationConnectionDto }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-neutral-950">{PROVIDER_INFO[connection.provider].label}</span>
        <Badge tone={STATUS_TONE[connection.status]}>{CONNECTION_STATUS_LABELS[connection.status]}</Badge>
      </div>
      <p className="text-sm text-neutral-700">
        {connection.account} · connecté le {formatDateTime(connection.connectedAt)}
        {connection.lastSyncAt ? ` · dernier échange ${formatRelative(connection.lastSyncAt)}` : ''}
      </p>
    </div>
  );
}

function CalendarCard() {
  const qc = useQueryClient();
  const cal = useCalendarIntegration();
  const [error, setError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: integrationKeys.calendar });
  const settings = useMutation({
    mutationFn: (v: { syncEnabled: boolean; calendarId: string }) =>
      api('PUT', `/v1/integrations/calendar/${cal.data!.connection!.id}/settings`, { expectedVersion: cal.data!.connection!.version, ...v }),
    onSuccess: refresh,
    onError: (e) => setError(message(e)),
  });
  const connect = async (provider: string) => {
    setConnecting(provider);
    setError(null);
    try {
      await startConnect(provider);
    } catch (e) {
      setError(message(e));
      setConnecting(null);
    }
  };

  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Mon agenda</h2>
      <p className="mt-1 text-sm text-neutral-700">
        Vos entretiens TalentFlow s’ajoutent à votre agenda, sans le nom du candidat ni le contenu du dossier. Vos plages occupées aident l’équipe à planifier, sans leur titre.
      </p>
      <div className="mt-4 flex flex-col gap-4">
        {cal.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : cal.error ? (
          <Alert>{cal.error.message}</Alert>
        ) : !cal.data.connection ? (
          <>
            <EmptyState title="Aucun agenda connecté" description="Sans agenda connecté, vous recevez une invitation .ics par email pour chaque entretien." />
            <div className="flex flex-wrap gap-3">
              {CALENDAR_PROVIDERS.map((p) => (
                <div key={p} className="flex flex-col gap-2 rounded-md border border-neutral-200 p-4 sm:w-80">
                  <Button onClick={() => connect(p)} loading={connecting === p}>
                    Connecter {PROVIDER_INFO[p].label}
                  </Button>
                  <Scopes provider={p} />
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <ConnectionHeader connection={cal.data.connection} />
            {cal.data.connection.status !== 'active' && (
              <Alert tone="warning" title="Synchronisation interrompue">
                {cal.data.connection.lastError?.message ?? PROVIDER_ERROR_MESSAGES.invalid_grant}{' '}
                {cal.data.failed > 0 ? `${cal.data.failed} entretien(s) à resynchroniser : ils restent dans TalentFlow.` : ''}
                <div className="mt-2">
                  <Button size="sm" onClick={() => connect(cal.data.connection!.provider)} loading={connecting !== null}>
                    Reconnecter
                  </Button>
                </div>
              </Alert>
            )}
            {cal.data.connection.status === 'active' && cal.data.connection.lastError && (
              <Alert tone="info">Dernier incident ({formatRelative(cal.data.connection.lastError.at)}) : {cal.data.connection.lastError.message}</Alert>
            )}
            {cal.data.connection.status === 'active' && (
              <div className="flex flex-wrap items-end gap-4">
                <label className="flex items-center gap-2 text-sm text-neutral-900">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={cal.data.connection.syncEnabled}
                    onChange={(e) => settings.mutate({ syncEnabled: e.target.checked, calendarId: cal.data.connection!.calendarId ?? 'primary' })}
                  />
                  Synchroniser mes entretiens
                </label>
                {cal.data.calendars.length > 0 && (
                  <SelectField
                    label="Agenda utilisé"
                    name="calendarId"
                    value={cal.data.connection.calendarId ?? 'primary'}
                    onChange={(e) => settings.mutate({ syncEnabled: cal.data.connection!.syncEnabled, calendarId: e.target.value })}
                    options={cal.data.calendars.map((c) => ({ value: c.id, label: c.name }))}
                  />
                )}
              </div>
            )}
            <p className="text-sm text-neutral-700">
              {cal.data.pending > 0 ? `${cal.data.pending} synchronisation(s) en cours. ` : ''}
              {cal.data.failed > 0 && cal.data.connection.status === 'active' ? `${cal.data.failed} à resynchroniser depuis la page de l’entretien.` : ''}
            </p>
            <Scopes provider={cal.data.connection.provider} />
            {error && <Alert>{error}</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button variant="danger" onClick={() => setDisconnecting(true)}>
                Déconnecter
              </Button>
            </div>
            <FaultPanel connection={cal.data.connection} faults={SIMULATED_FAULTS.filter((f) => f !== 'channel_not_found' && f !== 'token_revoked')} onChange={refresh} />
            {disconnecting && (
              <DisconnectDialog
                connection={cal.data.connection}
                onClose={() => setDisconnecting(false)}
                onDone={refresh}
                extra="Les entretiens déjà présents dans votre agenda y restent ; les suivants ne sont plus synchronisés et vous recevez de nouveau les invitations .ics."
              />
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function SlackCard() {
  const qc = useQueryClient();
  const slack = useSlackIntegration();
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [channelId, setChannelId] = useState<string>('');
  const [events, setEvents] = useState<SlackEvent[]>([]);
  const conn = slack.data?.connection ?? null;
  useEffect(() => {
    setChannelId(conn?.channelId ?? '');
    setEvents(conn?.events ?? []);
  }, [conn?.version, conn?.channelId, conn?.events]);
  const refresh = (data?: unknown) => {
    if (data) qc.setQueryData(integrationKeys.slack, data);
    else qc.invalidateQueries({ queryKey: integrationKeys.slack });
  };
  const save = useMutation({
    mutationFn: () => api('PUT', '/v1/integrations/slack/settings', { expectedVersion: conn!.version, channelId: channelId || null, events }),
    onSuccess: (d) => {
      setError(null);
      refresh(d);
    },
    onError: (e) => setError(message(e)),
  });
  const test = useMutation({
    mutationFn: () => api('POST', '/v1/integrations/slack/test'),
    onSuccess: (d) => {
      setError(null);
      refresh(d);
    },
    onError: (e) => setError(message(e)),
  });
  const dirty = conn && (channelId !== (conn.channelId ?? '') || events.join() !== conn.events.join());

  return (
    <Card>
      <h2 className="text-heading-sm font-semibold">Slack</h2>
      <p className="mt-1 text-sm text-neutral-700">
        Notifications opérationnelles dans un canal : l’offre concernée et un lien vers TalentFlow. Jamais de nom, d’email, de CV, de note ni de motif de refus ; le lien exige une connexion et respecte les droits de chacun.
      </p>
      <div className="mt-4 flex flex-col gap-4">
        {slack.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : slack.error ? (
          <Alert>{slack.error.message}</Alert>
        ) : !conn ? (
          <div className="flex flex-col gap-2 sm:w-80">
            <Button
              onClick={async () => {
                setConnecting(true);
                try {
                  await startConnect('slack');
                } catch (e) {
                  setError(message(e));
                  setConnecting(false);
                }
              }}
              loading={connecting}
            >
              Connecter Slack
            </Button>
            <Scopes provider="slack" />
            {error && <Alert>{error}</Alert>}
          </div>
        ) : (
          <>
            <ConnectionHeader connection={conn} />
            {conn.status !== 'active' && conn.lastError && (
              <Alert tone="warning" title="Action requise">
                {conn.lastError.message}
                {conn.status === 'expired' && (
                  <div className="mt-2">
                    <Button size="sm" onClick={() => startConnect('slack').catch((e) => setError(message(e)))}>
                      Reconnecter Slack
                    </Button>
                  </div>
                )}
              </Alert>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <SelectField
                label="Canal"
                name="channelId"
                value={channelId}
                onChange={(e) => setChannelId(e.target.value)}
                options={[{ value: '', label: 'Choisir un canal…' }, ...slack.data.channels.map((c) => ({ value: c.id, label: `#${c.name}` }))]}
                hint={slack.data.channels.length === 0 ? 'Liste des canaux indisponible pour le moment.' : undefined}
              />
              <fieldset>
                <legend className="mb-2 text-sm font-medium text-neutral-900">Événements notifiés</legend>
                <div className="flex flex-col gap-2">
                  {SLACK_EVENTS.map((ev) => (
                    <label key={ev} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4"
                        checked={events.includes(ev)}
                        onChange={(e) => setEvents((list) => (e.target.checked ? [...list, ev] : list.filter((x) => x !== ev)))}
                      />
                      <span>
                        {SLACK_EVENT_LABELS[ev].label}
                        <span className="block text-xs text-neutral-700">Exemple : « {SLACK_EVENT_LABELS[ev].example} »</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            {error && <Alert>{error}</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => save.mutate()} disabled={!dirty} loading={save.isPending}>
                Enregistrer
              </Button>
              <Button variant="secondary" onClick={() => test.mutate()} disabled={Boolean(dirty) || !conn.channelId} loading={test.isPending}>
                Envoyer une notification de test
              </Button>
              <Button variant="danger" onClick={() => setDisconnecting(true)}>
                Déconnecter
              </Button>
            </div>

            <section>
              <h3 className="mb-2 text-sm font-semibold text-neutral-950">Derniers envois</h3>
              {slack.data.deliveries.length === 0 ? (
                <p className="text-sm text-neutral-700">Aucun envoi pour le moment.</p>
              ) : (
                <ul className="divide-y divide-neutral-100 rounded-md border border-neutral-200">
                  {slack.data.deliveries.map((d) => (
                    <li key={d.id} className="flex flex-col gap-1 px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={d.status === 'sent' ? 'success' : d.status === 'failed' ? 'danger' : 'neutral'}>{SLACK_DELIVERY_STATUS_LABELS[d.status]}</Badge>
                        <span className="text-xs text-neutral-700">
                          {d.event === 'test' ? 'Test' : SLACK_EVENT_LABELS[d.event].label} · {formatDateTime(d.createdAt)}
                        </span>
                      </div>
                      <p className="break-words text-neutral-900">{d.text}</p>
                      {d.errorMessage && <p className="text-xs text-danger-700">{d.errorMessage}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <FaultPanel connection={conn} faults={SIMULATED_FAULTS.filter((f) => f !== 'invalid_grant')} onChange={() => refresh()} />
            {disconnecting && (
              <DisconnectDialog connection={conn} onClose={() => setDisconnecting(false)} onDone={() => refresh()} extra="Plus aucune notification n’est envoyée dans Slack." />
            )}
          </>
        )}
      </div>
    </Card>
  );
}

/** Connecteurs (Lot 4) : agenda personnel pour chacun, Slack pour l'Admin. Fournisseurs simulés en local. */
export default function IntegrationsPage() {
  const { data: me } = useMe();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [result, setResult] = useState<{ provider: string; result: string; code: string | null } | null>(null);
  useEffect(() => {
    const r = params.get('result');
    if (r) {
      setResult({ provider: params.get('provider') ?? '', result: r, code: params.get('code') });
      router.replace(pathname);
    }
  }, [params, router, pathname]);
  const info = result ? RESULT_MESSAGES[result.result] : null;
  const label = result && result.provider in PROVIDER_INFO ? PROVIDER_INFO[result.provider as IntegrationProvider].label : '';

  return (
    <>
      <PageHeader
        title="Intégrations"
        description="Relier TalentFlow à vos outils, avec des droits minimaux et révocables. Fournisseurs simulés en local : aucun compte Google, Microsoft ou Slack n’est contacté."
      />
      {info && (
        <div className="mb-6">
          <Alert tone={info.tone} title={label}>
            {info.text}
            {result?.code && result.result !== 'connected' ? ` (${PROVIDER_ERROR_MESSAGES[result.code] ? PROVIDER_ERROR_MESSAGES[result.code] : result.code})` : ''}
          </Alert>
        </div>
      )}
      <div className="flex flex-col gap-6">
        <CalendarCard />
        {hasPermission(me, 'integrations.slack.manage') && <SlackCard />}
        <Card>
          <h2 className="text-heading-sm font-semibold">Diffusion des offres</h2>
          <p className="mt-1 text-sm text-neutral-700">
            LinkedIn n’ouvre plus de nouveaux partenariats de publication : TalentFlow ne récupère aucune donnée sur LinkedIn. Chaque offre propose à la place des liens suivis par canal (LinkedIn, job boards, écoles), qui renseignent la source des candidatures, et un flux des offres publiées. Retrouvez-les dans l’onglet « Diffusion » de chaque offre.
          </p>
        </Card>
      </div>
    </>
  );
}
