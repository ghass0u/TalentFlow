'use client';

import { useState, type ReactNode } from 'react';
import { AI_CATEGORIES, AI_CATEGORY_DEFINITIONS, AI_CATEGORY_LABELS, type AiCategory } from '@talentflow/shared';
import type { AiMarkers } from '@/components/recruiting/kanban';
import { useAiSettings, useAiSummary } from '@/lib/copilot';

/**
 * Barre Copilot au-dessus du pipeline : dossiers en attente de revue et mise en
 * évidence par catégorie. Aucune carte n'est masquée ni réordonnée.
 */
export function AiPipelineBar({ jobId, children }: { jobId: string; children: (markers: AiMarkers | null) => ReactNode }) {
  const settings = useAiSettings();
  const enabled = Boolean(settings.data?.enabled);
  const summary = useAiSummary(jobId, enabled);
  const [highlight, setHighlight] = useState<AiCategory | null>(null);
  if (!enabled || !summary.data || summary.data.analyzed === 0) return <>{children(null)}</>;
  const s = summary.data;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-neutral-200 bg-surface px-3 py-2 text-sm" role="group" aria-label="Repères du Copilot IA">
        <span className="font-medium text-neutral-900">Copilot IA</span>
        <span className="text-neutral-700">
          {s.pendingReview} revue(s) à faire · {s.analyzed} dossier(s) analysé(s)
        </span>
        <span className="mx-1 h-4 w-px bg-neutral-200" aria-hidden />
        <span className="text-neutral-700">Mettre en évidence :</span>
        {AI_CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={highlight === c}
            title={AI_CATEGORY_DEFINITIONS[c].definition}
            onClick={() => setHighlight((h) => (h === c ? null : c))}
            className={`h-7 rounded-full border px-2.5 text-xs font-medium ${highlight === c ? 'border-brand-700 bg-brand-100 text-brand-900' : 'border-neutral-300 text-neutral-800 hover:bg-neutral-100'}`}
          >
            {AI_CATEGORY_LABELS[c]} ({s.byCategory[c]})
          </button>
        ))}
      </div>
      {children({ applications: s.applications, highlight })}
    </>
  );
}
