'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { RETENTION_TASK_LABELS, type PrivacySettingsDto, type PurgeMode, type RetentionTaskDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { govKeys, usePrivacySettings, useRetentionTasks } from '@/lib/governance';

/** Politique de conservation (US-11.3), paramétrable par le Privacy Admin. */
export function RetentionSettings({ canManage }: { canManage: boolean }) {
  const queryClient = useQueryClient();
  const settings = usePrivacySettings();
  const [draft, setDraft] = useState<PrivacySettingsDto | null>(null);
  const [error, setError] = useState<{ message: string; fields: Record<string, string[]> } | null>(null);
  const [saved, setSaved] = useState(false);
  const value = draft ?? settings.data;
  const save = useMutation({
    mutationFn: (v: PrivacySettingsDto) => api('PUT', '/v1/privacy/settings', v),
    onSuccess: () => {
      setDraft(null);
      setError(null);
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: govKeys.privacy });
    },
    onError: (err) =>
      setError(err instanceof ApiError ? { message: err.code === 'VERSION_CONFLICT' ? 'La politique a été modifiée entre-temps. Rechargez la page.' : err.message, fields: err.fields } : { message: 'Une erreur inattendue est survenue.', fields: {} }),
  });
  const run = useMutation({
    mutationFn: () => api<Record<string, number>>('POST', '/v1/privacy/retention/run'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: govKeys.privacy }),
  });
  if (settings.isPending) return <Skeleton className="h-64 w-full" />;
  if (settings.error) return <Alert>{settings.error.message}</Alert>;
  const v = value!;
  const set = (patch: Partial<PrivacySettingsDto>) => {
    setSaved(false);
    setDraft({ ...v, ...patch });
  };
  const num = (k: keyof PrivacySettingsDto) => (e: React.ChangeEvent<HTMLInputElement>) => set({ [k]: Number(e.target.value) } as Partial<PrivacySettingsDto>);

  return (
    <Card className="max-w-4xl">
      <h2 className="text-lg font-semibold text-neutral-950">Politique de conservation</h2>
      <p className="mt-1 text-sm text-neutral-700">Appliquée chaque jour par un traitement automatique. Un gel légal suspend toujours la purge d’un dossier.</p>
      <form
        className="mt-4 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(v);
        }}
      >
        {error && <Alert>{error.message}</Alert>}
        {saved && <Alert tone="success">Politique enregistrée.</Alert>}
        <fieldset disabled={!canManage} className="grid gap-4 sm:grid-cols-2">
          <TextField label="Base active après une réponse négative (jours)" name="activeGraceDays" type="number" min={0} max={365} value={v.activeGraceDays} onChange={num('activeGraceDays')} errors={error?.fields.activeGraceDays} hint="Ensuite, le dossier passe en archive à accès restreint." />
          <TextField label="Archivage probatoire (années)" name="archiveYears" type="number" min={1} max={10} value={v.archiveYears} onChange={num('archiveYears')} errors={error?.fields.archiveYears} hint="Délai de prescription en matière de discrimination à l’embauche." />
          <TextField label="Vivier, après le dernier contact (mois)" name="poolMonths" type="number" min={1} max={60} value={v.poolMonths} onChange={num('poolMonths')} errors={error?.fields.poolMonths} hint="Uniquement pour les candidats ayant accepté le vivier." />
          <TextField label="Candidat recruté, après l’embauche (mois)" name="hiredMonths" type="number" min={1} max={36} value={v.hiredMonths} onChange={num('hiredMonths')} errors={error?.fields.hiredMonths} hint="Le dossier salarié relève ensuite du SIRH." />
          <SelectField
            label="À l’échéance"
            name="purgeMode"
            value={v.purgeMode}
            onChange={(e) => set({ purgeMode: e.target.value as PurgeMode })}
            options={[
              { value: 'review', label: 'Créer une tâche de revue (recommandé)' },
              { value: 'automatic', label: 'Anonymiser automatiquement' },
            ]}
          />
          <TextField label="Délai de réponse aux demandes de droits (jours)" name="requestDueDays" type="number" min={1} max={90} value={v.requestDueDays} onChange={num('requestDueDays')} errors={error?.fields.requestDueDays} hint="Un mois au plus selon le RGPD." />
        </fieldset>
        {canManage && (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={save.isPending} disabled={!draft}>
              Enregistrer
            </Button>
            <Button type="button" variant="secondary" loading={run.isPending} onClick={() => run.mutate()}>
              Lancer le traitement maintenant
            </Button>
            {run.data && <span className="text-sm text-neutral-700">Traitement terminé : {run.data.tasksCreated} nouvelle(s) échéance(s), {run.data.applicationsArchived} candidature(s) archivée(s).</span>}
          </div>
        )}
      </form>
    </Card>
  );
}

function DismissDialog({ task, onClose }: { task: RetentionTaskDto; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const dismiss = useMutation({
    mutationFn: () => api('POST', `/v1/privacy/tasks/${task.id}/dismiss`, { reason }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: govKeys.privacy });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Conserver le dossier" description={`Documentez pourquoi le dossier de ${task.candidate.name} est conservé au-delà de l’échéance.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          dismiss.mutate();
        }}
      >
        {dismiss.error && <Alert>{dismiss.error.message}</Alert>}
        <TextAreaField label="Motif" name="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={dismiss.isPending}>
            Conserver
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Échéances en mode revue : anonymiser ou conserver avec un motif. */
export function RetentionTasks() {
  const queryClient = useQueryClient();
  const tasks = useRetentionTasks();
  const [confirm, setConfirm] = useState<RetentionTaskDto | null>(null);
  const [dismissing, setDismissing] = useState<RetentionTaskDto | null>(null);
  const anonymize = useMutation({
    mutationFn: (t: RetentionTaskDto) => api('POST', `/v1/privacy/tasks/${t.id}/anonymize`),
    onSuccess: () => setConfirm(null),
    onSettled: () => queryClient.invalidateQueries({ queryKey: govKeys.privacy }),
  });

  return (
    <Card className="max-w-4xl p-0">
      <div className="px-6 pt-6">
        <h2 className="text-lg font-semibold text-neutral-950">Échéances à traiter</h2>
        <p className="mt-1 text-sm text-neutral-700">L’anonymisation est définitive : identité, coordonnées, documents et textes libres sont effacés. Les statistiques agrégées sont conservées.</p>
      </div>
      {tasks.isPending ? (
        <div className="p-6">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : tasks.error ? (
        <div className="p-6">
          <Alert>{tasks.error.message}</Alert>
        </div>
      ) : tasks.data.length === 0 ? (
        <div className="p-6">
          <EmptyState title="Aucune échéance" description="Les dossiers arrivés au terme de leur durée de conservation apparaîtront ici." />
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-neutral-100">
          {tasks.data.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
              <div>
                <p className="flex items-center gap-2 font-medium text-neutral-950">
                  {t.candidate.name} {t.candidate.legalHold && <Badge tone="warning">Gel légal</Badge>}
                </p>
                <p className="text-sm text-neutral-700">
                  {RETENTION_TASK_LABELS[t.kind]} · échue le {formatDate(t.dueAt)}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setDismissing(t)}>
                  Conserver…
                </Button>
                <Button size="sm" variant="danger" disabled={t.candidate.legalHold} title={t.candidate.legalHold ? 'Levez le gel légal avant de supprimer' : undefined} onClick={() => setConfirm(t)}>
                  Anonymiser
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <Dialog open onOpenChange={(o) => !o && setConfirm(null)} title="Anonymiser ce dossier ?" description={`${confirm.candidate.name} : cette action est définitive.`}>
          {anonymize.error && <Alert>{anonymize.error.message}</Alert>}
          <div className="mt-4 flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Annuler
            </Button>
            <Button variant="danger" loading={anonymize.isPending} onClick={() => anonymize.mutate(confirm)}>
              Anonymiser définitivement
            </Button>
          </div>
        </Dialog>
      )}
      {dismissing && <DismissDialog task={dismissing} onClose={() => setDismissing(null)} />}
      <p className="px-6 pb-6 pt-2 text-xs text-neutral-600">
        Les gels légaux se posent depuis la fiche candidat, section « Données personnelles ». <Link href="/app/settings/privacy" className="underline">Vue d’ensemble</Link>
      </p>
    </Card>
  );
}
