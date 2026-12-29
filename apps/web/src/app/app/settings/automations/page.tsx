'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_ACTIONS,
  AUTOMATION_DELAYS,
  AUTOMATION_RULE_STATUS_LABELS,
  AUTOMATION_TRIGGER_LABELS,
  AUTOMATION_TRIGGERS,
  NOTIFY_RECIPIENT_LABELS,
  NOTIFY_RECIPIENTS,
  STAGE_CATEGORY_LABELS,
  type AutomationAction,
  type AutomationActionType,
  type AutomationRuleDto,
  type AutomationTrigger,
  type NotifyRecipient,
  type ReminderSettingsDto,
  type StageCategory,
} from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { SelectField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { useEmailTemplates } from '@/lib/collaboration';
import { formatDateTime, formatRelative } from '@/lib/format';
import { govKeys, useReminderSettings, useRules, useRuns } from '@/lib/governance';
import { useJobs, useSources } from '@/lib/recruiting';

const STAGE_OPTIONS: StageCategory[] = ['new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'];
const delayLabel = (m: number) => (m === 0 ? 'Immédiatement' : m < 1440 ? `Après ${m / 60} h` : `Après ${m / 1440} jour${m > 1440 ? 's' : ''}`);
const statusTone = { draft: 'neutral', active: 'success', inactive: 'warning' } as const;

function RuleDialog({ rule, onClose }: { rule: AutomationRuleDto | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const jobs = useJobs();
  const sources = useSources();
  const templates = useEmailTemplates();
  const [name, setName] = useState(rule?.name ?? '');
  const [trigger, setTrigger] = useState<AutomationTrigger>(rule?.trigger ?? 'application.created');
  const [stageCategory, setStageCategory] = useState<string>(rule?.conditions.stageCategory ?? 'interview');
  const [jobId, setJobId] = useState(rule?.conditions.jobId ?? '');
  const [sourceKey, setSourceKey] = useState(rule?.conditions.sourceKey ?? '');
  const [actionType, setActionType] = useState<AutomationActionType>(rule?.action.type ?? 'notify');
  const [recipients, setRecipients] = useState<NotifyRecipient>(rule?.action.type === 'notify' ? rule.action.recipients : 'hiring_manager');
  const [templateId, setTemplateId] = useState(rule?.action.type === 'send_email' ? rule.action.templateId : '');
  const [tagLabel, setTagLabel] = useState(rule?.action.type === 'add_tag' ? rule.action.tagLabel : '');
  const [delayMinutes, setDelayMinutes] = useState(String(rule?.delayMinutes ?? 0));
  const [error, setError] = useState<{ message: string; fields: Record<string, string[]> } | null>(null);

  const action: AutomationAction =
    actionType === 'notify' ? { type: 'notify', recipients } : actionType === 'send_email' ? { type: 'send_email', templateId } : { type: 'add_tag', tagLabel };
  const body = {
    name,
    trigger,
    conditions: { jobId: jobId || null, sourceKey: sourceKey || null, stageCategory: trigger === 'application.stage_entered' ? stageCategory : null },
    action,
    delayMinutes: Number(delayMinutes),
  };
  const save = useMutation({
    mutationFn: () => (rule ? api('PATCH', `/v1/automations/rules/${rule.id}`, { ...body, version: rule.version }) : api('POST', '/v1/automations/rules', body)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: govKeys.rules });
      onClose();
    },
    onError: (err) =>
      setError(
        err instanceof ApiError
          ? { message: err.code === 'VERSION_CONFLICT' ? 'Cette règle a été modifiée entre-temps. Fermez puis rouvrez-la.' : err.message, fields: err.fields }
          : { message: 'Une erreur inattendue est survenue.', fields: {} },
      ),
  });
  const f = (k: string) => error?.fields[k];

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={rule ? 'Modifier la règle' : 'Nouvelle règle'}
      description={rule?.status === 'active' ? 'La règle reste active : la modification crée une nouvelle version, les exécutions déjà planifiées de l’ancienne sont ignorées.' : 'La règle est créée en brouillon : activez-la quand elle est prête.'}
      wide
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {error && <Alert>{error.message}</Alert>}
        <TextField label="Nom de la règle" name="name" value={name} onChange={(e) => setName(e.target.value)} required errors={f('name')} />
        <fieldset className="grid gap-4 rounded-md border border-neutral-200 p-4 sm:grid-cols-2">
          <legend className="px-1 text-sm font-semibold text-neutral-950">Quand</legend>
          <SelectField label="Déclencheur" name="trigger" value={trigger} onChange={(e) => setTrigger(e.target.value as AutomationTrigger)} options={AUTOMATION_TRIGGERS.map((t) => ({ value: t, label: AUTOMATION_TRIGGER_LABELS[t] }))} />
          {trigger === 'application.stage_entered' && (
            <SelectField label="Étape" name="conditions.stageCategory" value={stageCategory} onChange={(e) => setStageCategory(e.target.value)} options={STAGE_OPTIONS.map((c) => ({ value: c, label: STAGE_CATEGORY_LABELS[c] }))} errors={f('conditions.stageCategory')} />
          )}
          <SelectField label="Offre (facultatif)" name="conditions.jobId" value={jobId} onChange={(e) => setJobId(e.target.value)} options={[{ value: '', label: 'Toutes les offres' }, ...(jobs.data ?? []).map((j) => ({ value: j.id, label: j.title }))]} errors={f('conditions.jobId')} />
          <SelectField label="Source (facultatif)" name="conditions.sourceKey" value={sourceKey} onChange={(e) => setSourceKey(e.target.value)} options={[{ value: '', label: 'Toutes les sources' }, ...(sources.data ?? []).map((s) => ({ value: s.key, label: s.name }))]} />
        </fieldset>
        <fieldset className="grid gap-4 rounded-md border border-neutral-200 p-4 sm:grid-cols-2">
          <legend className="px-1 text-sm font-semibold text-neutral-950">Alors</legend>
          <SelectField label="Action" name="action.type" value={actionType} onChange={(e) => setActionType(e.target.value as AutomationActionType)} options={AUTOMATION_ACTIONS.map((a) => ({ value: a, label: AUTOMATION_ACTION_LABELS[a] }))} />
          {actionType === 'notify' && (
            <SelectField label="Destinataires" name="action.recipients" value={recipients} onChange={(e) => setRecipients(e.target.value as NotifyRecipient)} options={NOTIFY_RECIPIENTS.map((r) => ({ value: r, label: NOTIFY_RECIPIENT_LABELS[r] }))} />
          )}
          {actionType === 'send_email' && (
            <SelectField
              label="Modèle d’email"
              name="action.templateId"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              options={[{ value: '', label: 'Choisir un modèle' }, ...(templates.data ?? []).filter((t) => t.active).map((t) => ({ value: t.id, label: t.name }))]}
              errors={f('action.templateId')}
            />
          )}
          {actionType === 'add_tag' && <TextField label="Étiquette" name="action.tagLabel" value={tagLabel} onChange={(e) => setTagLabel(e.target.value)} maxLength={40} errors={f('action.tagLabel')} />}
          <SelectField label="Délai" name="delayMinutes" value={delayMinutes} onChange={(e) => setDelayMinutes(e.target.value)} options={AUTOMATION_DELAYS.map((d) => ({ value: String(d), label: delayLabel(d) }))} />
        </fieldset>
        <p className="text-sm text-neutral-700">
          Une automatisation ne déplace, ne refuse ni ne classe jamais une candidature. Les messages de refus restent relus et envoyés par une personne.
        </p>
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={save.isPending}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const RUN_LABELS = { scheduled: 'Planifiée', executed: 'Exécutée', skipped: 'Ignorée', failed: 'Échec' } as const;
const RUN_TONES = { scheduled: 'info', executed: 'success', skipped: 'neutral', failed: 'danger' } as const;

function RunsDialog({ rule, onClose }: { rule: AutomationRuleDto; onClose: () => void }) {
  const runs = useRuns(rule.id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Historique — ${rule.name}`} description="50 dernières exécutions." wide>
      {runs.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : runs.error ? (
        <Alert>{runs.error.message}</Alert>
      ) : runs.data.length === 0 ? (
        <EmptyState title="Aucune exécution" description="La règle ne s’est pas encore déclenchée." />
      ) : (
        <ul className="divide-y divide-neutral-100 text-sm">
          {runs.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium text-neutral-950">{r.candidateName ?? '—'}</span>
                <span className="text-neutral-600">
                  {' '}
                  · {formatDateTime(r.executedAt ?? r.createdAt)} · v{r.ruleVersion}
                  {r.detail ? ` · ${r.detail}` : ''}
                </span>
              </span>
              <Badge tone={RUN_TONES[r.status]}>{RUN_LABELS[r.status]}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function summary(rule: AutomationRuleDto, jobs: Map<string, string>, sources: Map<string, string>) {
  const when = [AUTOMATION_TRIGGER_LABELS[rule.trigger]];
  if (rule.conditions.stageCategory) when.push(`« ${STAGE_CATEGORY_LABELS[rule.conditions.stageCategory]} »`);
  if (rule.conditions.jobId) when.push(`sur ${jobs.get(rule.conditions.jobId) ?? 'une offre'}`);
  if (rule.conditions.sourceKey) when.push(`(source : ${sources.get(rule.conditions.sourceKey) ?? rule.conditions.sourceKey})`);
  const then =
    rule.action.type === 'notify' ? `notifier : ${NOTIFY_RECIPIENT_LABELS[rule.action.recipients]}` : rule.action.type === 'send_email' ? 'envoyer un email au candidat' : `étiquette « ${rule.action.tagLabel} »`;
  return `${when.join(' ')} → ${then}${rule.delayMinutes ? ` (${delayLabel(rule.delayMinutes).toLowerCase()})` : ''}`;
}

function RemindersCard() {
  const queryClient = useQueryClient();
  const settings = useReminderSettings();
  const [draft, setDraft] = useState<ReminderSettingsDto | null>(null);
  const [saved, setSaved] = useState(false);
  const value = draft ?? settings.data;
  const save = useMutation({
    mutationFn: (v: ReminderSettingsDto) => api<ReminderSettingsDto>('PUT', '/v1/automations/reminders', v),
    onSuccess: (data) => {
      queryClient.setQueryData(govKeys.reminders, data);
      setDraft(null);
      setSaved(true);
    },
  });
  const set = (patch: Partial<ReminderSettingsDto>) => {
    setSaved(false);
    setDraft({ ...value!, ...patch });
  };

  return (
    <Card className="max-w-4xl">
      <h2 className="text-lg font-semibold text-neutral-950">Rappels d’évaluation</h2>
      <p className="mt-1 text-sm text-neutral-700">Relance les participants qui n’ont pas soumis leur évaluation après un entretien, avec copie au recruteur responsable.</p>
      {settings.isPending ? (
        <Skeleton className="mt-4 h-24 w-full" />
      ) : settings.error ? (
        <div className="mt-4">
          <Alert>{settings.error.message}</Alert>
        </div>
      ) : (
        <form
          className="mt-4 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(value!);
          }}
        >
          {save.error && <Alert>{save.error.message}</Alert>}
          {saved && <Alert tone="success">Paramètres enregistrés.</Alert>}
          <label className="flex items-center gap-3 text-sm font-medium text-neutral-950">
            <input type="checkbox" className="size-4" checked={value!.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Activer les rappels
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField label="Premier rappel après (heures)" name="delayHours" type="number" min={1} max={240} value={value!.delayHours} onChange={(e) => set({ delayHours: Number(e.target.value) })} />
            <TextField label="Intervalle entre rappels (heures)" name="intervalHours" type="number" min={12} max={168} value={value!.intervalHours} onChange={(e) => set({ intervalHours: Number(e.target.value) })} />
            <TextField label="Nombre maximal de rappels" name="maxReminders" type="number" min={1} max={5} value={value!.maxReminders} onChange={(e) => set({ maxReminders: Number(e.target.value) })} />
          </div>
          <label className="flex items-center gap-3 text-sm text-neutral-900">
            <input type="checkbox" className="size-4" checked={value!.businessDaysOnly} onChange={(e) => set({ businessDaysOnly: e.target.checked })} />
            Ne compter que les jours ouvrés (pas de rappel le week-end)
          </label>
          <label className="flex items-center gap-3 text-sm text-neutral-900">
            <input type="checkbox" className="size-4" checked={value!.sendEmail} onChange={(e) => set({ sendEmail: e.target.checked })} />
            Doubler la notification par un email
          </label>
          <div>
            <Button type="submit" loading={save.isPending} disabled={!draft}>
              Enregistrer
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

/** Automatisations (US-10.1) et rappels d'évaluation (US-10.2). */
export default function AutomationsPage() {
  const queryClient = useQueryClient();
  const rules = useRules();
  const jobs = useJobs();
  const jobTitles = new Map((jobs.data ?? []).map((j) => [j.id, j.title]));
  const sources = useSources();
  const sourceNames = new Map((sources.data ?? []).map((s) => [s.key, s.name]));
  const [editing, setEditing] = useState<AutomationRuleDto | 'new' | null>(null);
  const [history, setHistory] = useState<AutomationRuleDto | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (r: AutomationRuleDto) => api('POST', `/v1/automations/rules/${r.id}/${r.status === 'active' ? 'deactivate' : 'activate'}`),
    onSuccess: () => setToggleError(null),
    onError: (err) => setToggleError(err instanceof ApiError ? err.message : 'Une erreur inattendue est survenue.'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: govKeys.rules }),
  });

  return (
    <>
      <PageHeader title="Automatisations" description="Règles simples et explicables : un déclencheur, des conditions, une action." action={<Button onClick={() => setEditing('new')}>Nouvelle règle</Button>} />
      <div className="flex flex-col gap-6">
        <Card className="max-w-4xl p-0">
          {toggleError && (
            <div className="p-4 pb-0">
              <Alert>{toggleError}</Alert>
            </div>
          )}
          {rules.isPending ? (
            <div className="p-6">
              <Skeleton className="h-32 w-full" />
            </div>
          ) : rules.error ? (
            <div className="p-6">
              <Alert>{rules.error.message}</Alert>
            </div>
          ) : rules.data.length === 0 ? (
            <div className="p-6">
              <EmptyState title="Aucune règle" description="Prévenez automatiquement l’équipe d’une nouvelle candidature, ou étiquetez les profils à une étape." action={<Button onClick={() => setEditing('new')}>Créer une règle</Button>} />
            </div>
          ) : (
            <ul className="divide-y divide-neutral-100">
              {rules.data.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-medium text-neutral-950">
                      {r.name}
                      <Badge tone={statusTone[r.status]}>{AUTOMATION_RULE_STATUS_LABELS[r.status]}</Badge>
                    </p>
                    <p className="text-sm text-neutral-700">{summary(r, jobTitles, sourceNames)}</p>
                    <p className="text-xs text-neutral-600">
                      v{r.version} · {r.stats.executed} exécution(s), {r.stats.skipped} ignorée(s)
                      {r.stats.lastRunAt ? ` · dernière ${formatRelative(r.stats.lastRunAt)}` : ''}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setHistory(r)}>
                      Historique
                    </Button>
                    <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.id === r.id} onClick={() => toggle.mutate(r)}>
                      {r.status === 'active' ? 'Désactiver' : 'Activer'}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setEditing(r)}>
                      Modifier
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <RemindersCard />
      </div>
      {editing && <RuleDialog key={editing === 'new' ? 'new' : editing.id} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {history && <RunsDialog rule={history} onClose={() => setHistory(null)} />}
    </>
  );
}
