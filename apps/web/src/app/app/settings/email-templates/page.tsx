'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { renderTemplate, TEMPLATE_VARIABLES, type EmailTemplateDto } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, Card, EmptyState, Skeleton } from '@/components/ui/feedback';
import { TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { collabKeys, useEmailTemplates } from '@/lib/collaboration';
import { formatRelative } from '@/lib/format';

function TemplateDialog({ template, open, onClose }: { template: EmailTemplateDto | null; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(template?.name ?? '');
  const [subject, setSubject] = useState(template?.subject ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const unknown = [...new Set([...renderTemplate(subject, {}).unknown, ...renderTemplate(body, {}).unknown])];

  const save = useMutation({
    mutationFn: () =>
      template
        ? api('PATCH', `/v1/email-templates/${template.id}`, { name, subject, body, version: template.version })
        : api('POST', '/v1/email-templates', { name, subject, body, active: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: collabKeys.emailTemplates });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setFormError(err.code === 'VERSION_CONFLICT' ? 'Ce modèle a été modifié entre-temps. Fermez puis rouvrez-le.' : err.message);
      }
    },
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={template ? 'Modifier le modèle' : 'Nouveau modèle'} wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {formError && <Alert>{formError}</Alert>}
        <TextField label="Nom du modèle" name="name" value={name} onChange={(e) => setName(e.target.value)} required errors={errors.name} />
        <TextField label="Objet" name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} required errors={errors.subject} />
        <TextAreaField label="Message" name="body" rows={12} value={body} onChange={(e) => setBody(e.target.value)} required errors={errors.body} />
        {unknown.length > 0 && <Alert tone="warning">Variables inconnues : {unknown.map((v) => `{{${v}}}`).join(', ')}. Elles bloqueraient l’envoi.</Alert>}
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-brand-700">Variables disponibles</summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {Object.entries(TEMPLATE_VARIABLES).map(([k, label]) => (
              <div key={k} className="contents">
                <dt className="font-mono text-xs">{`{{${k}}}`}</dt>
                <dd className="text-neutral-700">{label}</dd>
              </div>
            ))}
          </dl>
        </details>
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={save.isPending} disabled={unknown.length > 0}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Modèles d'email (US-08.1) : variables contrôlées, désactivation plutôt que suppression. */
export default function EmailTemplatesPage() {
  const templates = useEmailTemplates();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<EmailTemplateDto | 'new' | null>(null);
  const toggle = useMutation({
    mutationFn: (t: EmailTemplateDto) => api('PATCH', `/v1/email-templates/${t.id}`, { active: !t.active, version: t.version }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: collabKeys.emailTemplates }),
  });

  return (
    <>
      <PageHeader
        title="Modèles d’email"
        description="Messages réutilisables pour écrire aux candidats depuis une candidature."
        action={<Button onClick={() => setEditing('new')}>Nouveau modèle</Button>}
      />
      <Card className="max-w-4xl p-0">
        {templates.isPending ? (
          <div className="p-6">
            <Skeleton className="h-32 w-full" />
          </div>
        ) : templates.error ? (
          <div className="p-6">
            <Alert>{templates.error.message}</Alert>
          </div>
        ) : templates.data.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Aucun modèle" description="Créez un premier modèle pour gagner du temps." />
          </div>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {templates.data.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-medium text-neutral-950">
                    {t.name}
                    {!t.active && <Badge>Désactivé</Badge>}
                  </p>
                  <p className="truncate text-sm text-neutral-600">
                    {t.subject} · modifié {formatRelative(t.updatedAt)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" loading={toggle.isPending && toggle.variables?.id === t.id} onClick={() => toggle.mutate(t)}>
                    {t.active ? 'Désactiver' : 'Réactiver'}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setEditing(t)}>
                    Modifier
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <TemplateDialog key={editing === 'new' ? 'new' : editing.id} template={editing === 'new' ? null : editing} open onClose={() => setEditing(null)} />}
    </>
  );
}
