'use client';

import { useCallback, useRef, useState } from 'react';
import type { ZodType } from 'zod';
import { ApiError } from './api';

export type FieldErrors = Record<string, string[]>;

/**
 * Gestion de formulaire conforme au PRD §3.4 :
 * - validation client avec le même schéma que le serveur ;
 * - erreurs par champ + résumé en haut, focus sur le premier champ invalide ;
 * - valeurs conservées en cas d'erreur ; bouton en état « loading » sans double envoi.
 */
export function useForm<T>(
  schema: ZodType<T>,
  onSubmit: (values: T, form: HTMLFormElement) => Promise<void>,
  options: { transform?: (raw: Record<string, unknown>) => Record<string, unknown> } = {},
) {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const focusFirstInvalid = (fieldErrors: FieldErrors) => {
    const first = Object.keys(fieldErrors)[0];
    if (!first || !formRef.current) return;
    const el = formRef.current.querySelector<HTMLElement>(`[name="${CSS.escape(first)}"]`);
    el?.focus();
  };

  const handleSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitting) return;
      const form = event.currentTarget;
      const entries = Object.fromEntries(new FormData(form).entries());
      const raw = options.transform ? options.transform(entries) : entries;
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        const fieldErrors: FieldErrors = {};
        for (const issue of parsed.error.issues) (fieldErrors[issue.path.join('.')] ??= []).push(issue.message);
        setErrors(fieldErrors);
        setFormError('Certains champs sont à corriger.');
        focusFirstInvalid(fieldErrors);
        return;
      }

      setErrors({});
      setFormError(null);
      setSubmitting(true);
      try {
        await onSubmit(parsed.data, form);
      } catch (err) {
        if (err instanceof ApiError) {
          setErrors(err.fields);
          setFormError(err.message);
          focusFirstInvalid(err.fields);
        } else {
          setFormError('Une erreur inattendue est survenue.');
        }
      } finally {
        setSubmitting(false);
      }
    },
    [schema, onSubmit, submitting, options],
  );

  return { formRef, errors, formError, submitting, handleSubmit, setFormError };
}

/** Remplace les chaînes vides par null pour les champs facultatifs (selects, nombres, identifiants). */
export function emptyToNull(fields: string[]) {
  return (raw: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, fields.includes(k) && v === '' ? null : v]));
}
