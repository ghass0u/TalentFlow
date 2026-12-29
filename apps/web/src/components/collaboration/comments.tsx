'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { COMMENT_VISIBILITY_LABELS, type CommentDto, type CommentVisibility } from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/feedback';
import { api, ApiError } from '@/lib/api';
import { collabKeys } from '@/lib/collaboration';
import { formatDateTime, formatRelative } from '@/lib/format';

export function useInvalidateApplication(applicationId: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: collabKeys.timeline(applicationId) });
    void queryClient.invalidateQueries({ queryKey: collabKeys.comments(applicationId) });
    void queryClient.invalidateQueries({ queryKey: collabKeys.application(applicationId) });
  };
}

/** Zone de saisie d'un commentaire d'équipe ou d'une note privée. */
export function CommentComposer({ applicationId, allowPrivate }: { applicationId: string; allowPrivate: boolean }) {
  const refresh = useInvalidateApplication(applicationId);
  const [body, setBody] = useState('');
  const [visibility, setVisibility] = useState<CommentVisibility>('team');
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => api<CommentDto>('POST', `/v1/applications/${applicationId}/comments`, { body, visibility }),
    onSuccess: () => {
      setBody('');
      setError(null);
      refresh();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Envoi impossible.'),
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim()) add.mutate();
      }}
      className="flex flex-col gap-2"
    >
      <label htmlFor={`comment-${applicationId}`} className="text-sm font-medium text-neutral-900">
        {visibility === 'private' ? 'Note privée' : 'Commentaire pour l’équipe'}
      </label>
      <textarea
        id={`comment-${applicationId}`}
        rows={3}
        maxLength={5000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-describedby={`comment-${applicationId}-hint`}
        className={`w-full rounded-md border px-3 py-2 text-sm focus:border-brand-600 focus:outline-none ${visibility === 'private' ? 'border-warning-800/40 bg-warning-100/40' : 'border-neutral-300'}`}
        placeholder={visibility === 'private' ? 'Visible uniquement de l’équipe recrutement…' : 'Partager une information avec l’équipe…'}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p id={`comment-${applicationId}-hint`} className="text-xs text-neutral-600">
          {visibility === 'private'
            ? 'Visible des Admins et Recruteurs uniquement.'
            : 'Visible de l’équipe de l’offre (Hiring Manager, participants aux entretiens).'}
        </p>
        <div className="flex items-center gap-2">
          {allowPrivate && (
            <label className="flex items-center gap-2 text-sm text-neutral-800">
              <input
                type="checkbox"
                className="size-4 accent-brand-700"
                checked={visibility === 'private'}
                onChange={(e) => setVisibility(e.target.checked ? 'private' : 'team')}
              />
              Note privée
            </label>
          )}
          <Button type="submit" size="sm" loading={add.isPending} disabled={!body.trim()}>
            Publier
          </Button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
    </form>
  );
}

/** Un commentaire, modifiable et supprimable par son auteur. */
export function CommentItem({ comment, applicationId }: { comment: CommentDto; applicationId: string }) {
  const refresh = useInvalidateApplication(applicationId);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(comment.body);
  const [error, setError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: () => api('PATCH', `/v1/comments/${comment.id}`, { body }),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Modification impossible.'),
  });
  const remove = useMutation({ mutationFn: () => api('DELETE', `/v1/comments/${comment.id}`), onSuccess: refresh });

  return (
    <div className={`rounded-md border p-3 ${comment.visibility === 'private' ? 'border-warning-800/30 bg-warning-100/30' : 'border-neutral-200 bg-surface'}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-neutral-600">
        <span className="font-semibold text-neutral-900">{comment.author.name}</span>
        <time dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
          {formatRelative(comment.createdAt)}
        </time>
        {comment.edited && <span>(modifié)</span>}
        {comment.visibility === 'private' && <Badge tone="warning">{COMMENT_VISIBILITY_LABELS.private}</Badge>}
      </div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (body.trim()) update.mutate();
          }}
          className="flex flex-col gap-2"
        >
          <label htmlFor={`edit-${comment.id}`} className="sr-only">
            Modifier le commentaire
          </label>
          <textarea
            id={`edit-${comment.id}`}
            rows={3}
            value={body}
            maxLength={5000}
            onChange={(e) => setBody(e.target.value)}
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm focus:border-brand-600 focus:outline-none"
          />
          {error && <p role="alert" className="text-sm text-danger-700">{error}</p>}
          <div className="flex gap-2">
            <Button size="sm" type="submit" loading={update.isPending}>
              Enregistrer
            </Button>
            <Button size="sm" variant="secondary" type="button" onClick={() => setEditing(false)}>
              Annuler
            </Button>
          </div>
        </form>
      ) : (
        <p className="whitespace-pre-line text-sm text-neutral-900">{comment.body}</p>
      )}
      {comment.canEdit && !editing && (
        <div className="mt-2 flex gap-3 text-xs">
          <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setEditing(true)}>
            Modifier
          </button>
          <button
            type="button"
            className="font-medium text-danger-700 hover:underline"
            onClick={() => {
              if (window.confirm('Supprimer ce commentaire ? Une trace restera visible dans l’historique.')) remove.mutate();
            }}
          >
            Supprimer
          </button>
        </div>
      )}
    </div>
  );
}
