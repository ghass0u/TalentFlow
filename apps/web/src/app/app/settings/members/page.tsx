'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertDialog } from 'radix-ui';
import { useState } from 'react';
import {
  ASSIGNABLE_ROLES,
  inviteMemberSchema,
  ROLE_LABELS,
  type InvitationDto,
  type MemberDto,
  type MeDto,
  type Role,
} from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { useForm } from '@/lib/forms';
import { hasPermission, useMe } from '@/lib/session';

const ROLE_OPTIONS = ASSIGNABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }));
const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });

function tenantPath(me: MeDto | undefined) {
  return (suffix: string) => `/v1/tenants/${me?.tenant.id}${suffix}`;
}

function InviteForm({ me }: { me: MeDto }) {
  const queryClient = useQueryClient();
  const path = tenantPath(me);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const { formRef, errors, formError, submitting, handleSubmit } = useForm(inviteMemberSchema, async (values) => {
    setSentTo(null);
    await api<InvitationDto>('POST', path('/invitations'), values);
    await queryClient.invalidateQueries({ queryKey: ['invitations'] });
    formRef.current?.reset();
    setSentTo(values.email);
  });

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
      {formError && <Alert>{formError}</Alert>}
      {sentTo && <Alert tone="success">Invitation envoyée à {sentTo}.</Alert>}
      <div className="grid gap-4 md:grid-cols-[1fr_220px_auto] md:items-start">
        <TextField label="Email" name="email" type="email" autoComplete="off" errors={errors.email} />
        <SelectField label="Rôle" name="role" defaultValue="interviewer" options={ROLE_OPTIONS} errors={errors.role} />
        <Button type="submit" loading={submitting} className="md:mt-6">
          Inviter
        </Button>
      </div>
    </form>
  );
}

function DisableDialog({ member, onConfirm, pending }: { member: MemberDto; onConfirm: () => void; pending: boolean }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>
        <Button variant="danger" size="sm">
          Désactiver
        </Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 bg-neutral-950/40" />
        <AlertDialog.Content className="fixed left-1/2 top-1/2 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg bg-surface p-6 shadow-lg">
          <AlertDialog.Title className="text-heading-sm font-semibold">Désactiver {member.name} ?</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm text-neutral-700">
            Ses sessions ouvertes sur cet espace seront fermées immédiatement. Ses contributions restent attribuées à son
            nom. Vous pourrez réactiver l'accès plus tard.
          </AlertDialog.Description>
          <div className="mt-6 flex justify-end gap-3">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary">Annuler</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant="danger" loading={pending} onClick={onConfirm}>
                Désactiver l'accès
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function MembersTable({ me }: { me: MeDto }) {
  const queryClient = useQueryClient();
  const path = tenantPath(me);
  const canManage = hasPermission(me, 'members.update_role');
  const [actionError, setActionError] = useState<string | null>(null);

  const members = useQuery({ queryKey: ['members'], queryFn: () => api<MemberDto[]>('GET', path('/members')) });

  const onError = (err: unknown) => setActionError(err instanceof ApiError ? err.message : 'Action impossible.');
  const onSuccess = () => {
    setActionError(null);
    return queryClient.invalidateQueries({ queryKey: ['members'] });
  };

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) => api('PATCH', path(`/members/${id}`), { role }),
    onSuccess,
    onError: (err) => {
      onError(err);
      // Restaure la valeur affichée si le serveur refuse le changement.
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    },
  });
  const toggle = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'disable' | 'enable' }) => api('POST', path(`/members/${id}/${action}`)),
    onSuccess,
    onError,
  });

  if (members.isPending) return <Skeleton className="h-32 w-full" />;
  if (members.error) return <Alert title="Chargement impossible">{members.error.message}</Alert>;

  return (
    <div className="flex flex-col gap-4">
      {actionError && <Alert>{actionError}</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Membres de l'espace</caption>
          <thead className="border-b border-neutral-200 text-neutral-700">
            <tr>
              <th scope="col" className="py-2 pr-4 font-medium">Membre</th>
              <th scope="col" className="py-2 pr-4 font-medium">Rôle</th>
              <th scope="col" className="py-2 pr-4 font-medium">Statut</th>
              <th scope="col" className="py-2 pr-4 font-medium">Arrivée</th>
              {canManage && <th scope="col" className="py-2 font-medium"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody>
            {members.data.map((m) => {
              const isSelf = m.userId === me.user.id;
              return (
                <tr key={m.id} className="border-b border-neutral-100 last:border-0">
                  <td className="py-3 pr-4">
                    <p className="font-medium text-neutral-950">
                      {m.name} {isSelf && <span className="font-normal text-neutral-600">(vous)</span>}
                    </p>
                    <p className="text-neutral-600">{m.email}</p>
                  </td>
                  <td className="py-3 pr-4">
                    {canManage && !isSelf ? (
                      <>
                        <label htmlFor={`role-${m.id}`} className="sr-only">
                          Rôle de {m.name}
                        </label>
                        <select
                          id={`role-${m.id}`}
                          value={m.role}
                          disabled={changeRole.isPending}
                          onChange={(e) => changeRole.mutate({ id: m.id, role: e.target.value as Role })}
                          className="h-8 rounded-md border border-neutral-300 bg-surface px-2"
                        >
                          {ROLE_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      </>
                    ) : (
                      ROLE_LABELS[m.role]
                    )}
                  </td>
                  <td className="py-3 pr-4">
                    {m.status === 'active' ? <Badge tone="success">Actif</Badge> : <Badge>Désactivé</Badge>}
                  </td>
                  <td className="tabular py-3 pr-4 text-neutral-700">
                    {m.joinedAt ? dateFormat.format(new Date(m.joinedAt)) : '—'}
                  </td>
                  {canManage && (
                    <td className="py-3 text-right">
                      {!isSelf &&
                        (m.status === 'active' ? (
                          <DisableDialog
                            member={m}
                            pending={toggle.isPending}
                            onConfirm={() => toggle.mutate({ id: m.id, action: 'disable' })}
                          />
                        ) : (
                          <Button
                            variant="secondary"
                            size="sm"
                            loading={toggle.isPending}
                            onClick={() => toggle.mutate({ id: m.id, action: 'enable' })}
                          >
                            Réactiver
                          </Button>
                        ))}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PendingInvitations({ me }: { me: MeDto }) {
  const queryClient = useQueryClient();
  const path = tenantPath(me);
  const [notice, setNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const invitations = useQuery({
    queryKey: ['invitations'],
    queryFn: () => api<InvitationDto[]>('GET', path('/invitations')),
  });

  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'resend' | 'revoke' }) =>
      api('POST', path(`/invitations/${id}/${action}`)),
    onSuccess: (_d, vars) => {
      setNotice({ tone: 'success', text: vars.action === 'resend' ? 'Invitation renvoyée.' : 'Invitation révoquée.' });
      return queryClient.invalidateQueries({ queryKey: ['invitations'] });
    },
    onError: (err) => setNotice({ tone: 'danger', text: err instanceof ApiError ? err.message : 'Action impossible.' }),
  });

  if (invitations.isPending) return <Skeleton className="h-16 w-full" />;
  if (invitations.error) return <Alert title="Chargement impossible">{invitations.error.message}</Alert>;
  if (invitations.data.length === 0) {
    return (
      <EmptyState
        title="Aucune invitation en attente"
        description="Les invitations envoyées apparaissent ici jusqu’à leur acceptation ou leur expiration (7 jours)."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <ul className="divide-y divide-neutral-100">
        {invitations.data.map((inv) => (
          <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="font-medium text-neutral-950">{inv.email}</p>
              <p className="text-sm text-neutral-600">
                {ROLE_LABELS[inv.role]} · expire le <span className="tabular">{dateFormat.format(new Date(inv.expiresAt))}</span>
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone="warning">En attente</Badge>
              <Button variant="secondary" size="sm" onClick={() => act.mutate({ id: inv.id, action: 'resend' })}>
                Renvoyer
              </Button>
              <Button variant="danger" size="sm" onClick={() => act.mutate({ id: inv.id, action: 'revoke' })}>
                Révoquer
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function MembersPage() {
  const { data: me } = useMe();
  if (!me) return null;

  if (!hasPermission(me, 'members.read')) {
    return (
      <>
        <PageHeader title="Membres" />
        <Alert tone="info">Vous n'avez pas accès à la gestion des membres de cet espace.</Alert>
      </>
    );
  }

  const canInvite = hasPermission(me, 'members.invite');
  return (
    <>
      <PageHeader title="Membres" description="Invitez votre équipe et attribuez à chacun le niveau d’accès adapté." />
      <div className="flex max-w-5xl flex-col gap-6">
        {canInvite && (
          <Card>
            <h2 className="mb-4 text-heading-sm font-semibold">Inviter un membre</h2>
            <InviteForm me={me} />
          </Card>
        )}
        <Card>
          <h2 className="mb-4 text-heading-sm font-semibold">Équipe</h2>
          <MembersTable me={me} />
        </Card>
        {canInvite && (
          <Card>
            <h2 className="mb-4 text-heading-sm font-semibold">Invitations en attente</h2>
            <PendingInvitations me={me} />
          </Card>
        )}
      </div>
    </>
  );
}
