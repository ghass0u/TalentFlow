'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ApplicationCardDto, PipelineDto, StageDto } from '@talentflow/shared';
import { api, ApiError } from '@/lib/api';
import { keys } from '@/lib/recruiting';

export interface MoveRequest {
  applicationId: string;
  candidateName: string;
  version: number;
  fromStageId: string;
  to: StageDto;
}

const needsReason = (stage: StageDto) => stage.category === 'rejected' || stage.category === 'withdrawn';

/**
 * Déplacement d'une candidature : mise à jour optimiste du Kanban, retour
 * arrière immédiat en cas d'erreur API (PRD §3.3 B), message explicite sur
 * conflit de version ou règle de transition.
 */
export function useMoveApplication(jobId: string, pipelineKey: readonly unknown[]) {
  const queryClient = useQueryClient();
  const [pendingReason, setPendingReason] = useState<MoveRequest | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (req: MoveRequest & { reason?: string; comment?: string }) =>
      api<ApplicationCardDto>('POST', `/v1/applications/${req.applicationId}/stage-transitions`, {
        toStageId: req.to.id,
        expectedVersion: req.version,
        reason: req.reason,
        comment: req.comment || undefined,
      }),
    onMutate: async (req) => {
      setError(null);
      await queryClient.cancelQueries({ queryKey: pipelineKey });
      const previous = queryClient.getQueryData<PipelineDto>(pipelineKey);
      if (previous) {
        let moved: ApplicationCardDto | undefined;
        const columns = previous.columns.map((col) => {
          if (col.stage.id !== req.fromStageId) return col;
          moved = col.cards.find((c) => c.id === req.applicationId);
          return { ...col, count: col.count - 1, cards: col.cards.filter((c) => c.id !== req.applicationId) };
        });
        queryClient.setQueryData<PipelineDto>(pipelineKey, {
          ...previous,
          columns: columns.map((col) =>
            col.stage.id === req.to.id && moved
              ? { ...col, count: col.count + 1, cards: [...col.cards, { ...moved, stageId: req.to.id }] }
              : col,
          ),
        });
      }
      return { previous };
    },
    onError: (err, _req, context) => {
      if (context?.previous) queryClient.setQueryData(pipelineKey, context.previous);
      setError(
        err instanceof ApiError
          ? err.code === 'VERSION_CONFLICT'
            ? 'Cette candidature a été modifiée entre-temps. Le pipeline a été rechargé.'
            : err.message
          : 'Déplacement impossible.',
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.job(jobId) });
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      void queryClient.invalidateQueries({ queryKey: keys.candidates });
      void queryClient.invalidateQueries({ queryKey: ['jobs', jobId, 'applications'] });
      void queryClient.invalidateQueries({ queryKey: pipelineKey });
    },
  });

  const move = (req: MoveRequest) => {
    if (req.fromStageId === req.to.id) return;
    if (needsReason(req.to)) setPendingReason(req);
    else mutation.mutate(req);
  };

  return {
    move,
    error,
    clearError: () => setError(null),
    pendingReason,
    cancelReason: () => setPendingReason(null),
    confirmReason: (reason: string, comment: string) => {
      if (!pendingReason) return;
      mutation.mutate({ ...pendingReason, reason, comment }, { onSettled: () => setPendingReason(null) });
    },
    isPending: mutation.isPending,
  };
}
