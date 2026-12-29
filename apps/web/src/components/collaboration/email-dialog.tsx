'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { TEMPLATE_VARIABLES, type ApplicationDetailDto, type CommunicationDto, type EmailPreviewDto } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { formatInterviewSlot, useEmailTemplates } from '@/lib/collaboration';
import { useDebounced } from '@/lib/hooks';
import { useInvalidateApplication } from './comments';

/**
 * Email à un candidat depuis sa candidature (US-08.1) : modèle facultatif,
 * aperçu avec variables résolues, envoi bloqué tant qu'une variable manque.
 */
export function EmailDialog({ open, onClose, application }: { open: boolean; onClose: () => void; application: ApplicationDetailDto }) {
  const templates = useEmailTemplates(open);
  const refresh = useInvalidateApplication(application.id);
  const upcoming = application.interviews.filter((i) => i.status === 'scheduled');
  const [templateId, setTemplateId] = useState('');
  const [interviewId, setInterviewId] = useState(upcoming[0]?.id ?? '');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // Une clé par message composé : un double clic n'envoie qu'un email.
  const idempotencyKey = useRef(crypto.randomUUID());

  const input = { templateId: templateId || null, interviewId: interviewId || null, subject, body };
  const debounced = useDebounced(JSON.stringify(input), 350);
  const preview = useQuery({
    queryKey: ['email-preview', application.id, debounced],
    queryFn: () => api<EmailPreviewDto>('POST', `/v1/applications/${application.id}/emails/preview`, JSON.parse(debounced)),
    enabled: open && Boolean(subject.trim() && body.trim()),
    placeholderData: (prev) => prev,
    retry: false,
  });

  const send = useMutation({
    mutationFn: () => api<CommunicationDto>('POST', `/v1/applications/${application.id}/emails`, input, { 'idempotency-key': idempotencyKey.current }),
    onSuccess: () => {
      setSent(true);
      refresh();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Envoi impossible.'),
  });

  const reset = () => {
    setTemplateId('');
    setSubject('');
    setBody('');
    setError(null);
    setSent(false);
    idempotencyKey.current = crypto.randomUUID();
    onClose();
  };

  const chooseTemplate = (id: string) => {
    setTemplateId(id);
    const t = templates.data?.find((x) => x.id === id);
    if (t) {
      setSubject(t.subject);
      setBody(t.body);
    }
  };

  const insertVariable = (name: string) => setBody((b) => `${b}{{${name}}}`);
  const activeTemplates = (templates.data ?? []).filter((t) => t.active);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && reset()} title={`Écrire à ${application.candidate.name}`} wide>
      {sent ? (
        <div className="flex flex-col gap-4">
          <Alert tone="success" title="Message transmis">
            L’email part dans quelques secondes. Son statut réel (envoyé ou échec) apparaît dans l’historique de la candidature.
          </Alert>
          <div className="flex justify-end">
            <Button onClick={reset}>Fermer</Button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            send.mutate();
          }}
        >
          {error && <Alert>{error}</Alert>}
          <div className="grid gap-4 md:grid-cols-2">
            <SelectField
              label="Modèle"
              name="templateId"
              value={templateId}
              onChange={(e) => chooseTemplate(e.target.value)}
              options={[{ value: '', label: 'Message libre' }, ...activeTemplates.map((t) => ({ value: t.id, label: t.name }))]}
            />
            <SelectField
              label="Entretien concerné"
              name="interviewId"
              value={interviewId}
              onChange={(e) => setInterviewId(e.target.value)}
              options={[
                { value: '', label: 'Aucun' },
                ...upcoming.map((i) => ({ value: i.id, label: formatInterviewSlot(i.startAt, i.endAt, i.timezone) })),
              ]}
              hint="Pour les variables {{entretien.*}}."
            />
          </div>
          <TextField label="Objet" name="subject" value={subject} onChange={(e) => setSubject(e.target.value)} required />
          <TextAreaField label="Message" name="body" rows={10} value={body} onChange={(e) => setBody(e.target.value)} required />
          <div>
            <p className="mb-1 text-xs font-medium text-neutral-700">Insérer une variable</p>
            <div className="flex flex-wrap gap-1">
              {Object.entries(TEMPLATE_VARIABLES).map(([name, label]) => (
                <button
                  key={name}
                  type="button"
                  title={label}
                  onClick={() => insertVariable(name)}
                  className="rounded-full bg-neutral-100 px-2 py-0.5 font-mono text-xs text-neutral-800 hover:bg-neutral-200"
                >
                  {`{{${name}}}`}
                </button>
              ))}
            </div>
          </div>

          {preview.data && (
            <section aria-labelledby="email-preview-title" className="rounded-md border border-neutral-200 bg-neutral-50 p-4">
              <h3 id="email-preview-title" className="mb-2 text-sm font-semibold text-neutral-900">
                Aperçu
              </h3>
              <p className="text-xs text-neutral-600">À : {preview.data.to ?? 'aucune adresse'}</p>
              <p className="mt-1 text-sm font-medium text-neutral-950">{preview.data.subject}</p>
              <p className="mt-2 whitespace-pre-line text-sm text-neutral-800">{preview.data.body}</p>
              {preview.data.blockers.length > 0 && (
                <div className="mt-3">
                  <Alert tone="warning" title="Envoi impossible pour l’instant">
                    <ul className="list-disc pl-5">
                      {preview.data.blockers.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  </Alert>
                </div>
              )}
            </section>
          )}

          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={reset}>
              Annuler
            </Button>
            <Button type="submit" loading={send.isPending} disabled={!preview.data?.canSend || preview.isFetching}>
              Envoyer
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
