'use client';

import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import Link from 'next/link';
import { createContext, useContext, useEffect, useState } from 'react';
import type { AiCategory, ApplicationCardDto, Page, PipelineDto, StageDto } from '@talentflow/shared';
import { CategoryBadge } from '@/components/copilot/analysis-panel';
import { Avatar, STAGE_TONES } from '@/components/recruiting/status';
import { Button } from '@/components/ui/button';
import { Alert, Badge, EmptyState, Skeleton } from '@/components/ui/feedback';
import { ActionMenu } from '@/components/ui/menu';
import { api, qs } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { ReasonDialog } from './move-dialog';
import { useMoveApplication } from './use-move-application';

export interface PipelineFilters {
  q: string;
  sourceIds: string[];
  tagIds: string[];
}

const DRAG_TYPE = 'application/x-talentflow-application';

/**
 * Repères du Copilot sur les cartes (catégorie de traitement, revue en attente).
 * Le filtre de catégorie met en évidence sans jamais masquer ni réordonner.
 */
export interface AiMarkers {
  applications: Record<string, { category: AiCategory | null; status: string; stale: boolean }>;
  highlight: AiCategory | null;
}
export const AiMarkersContext = createContext<AiMarkers | null>(null);

function AiMarker({ applicationId }: { applicationId: string }) {
  const ai = useContext(AiMarkersContext);
  const m = ai?.applications[applicationId];
  if (!m) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1 text-xs">
      {m.stale ? <Badge tone="neutral">Analyse périmée</Badge> : m.category && <CategoryBadge category={m.category} />}
      {m.status === 'ready_for_review' && !m.stale && <Badge tone="neutral">Revue à faire</Badge>}
    </div>
  );
}

function Card({
  card,
  stages,
  canMove,
  onMove,
}: {
  card: ApplicationCardDto;
  stages: StageDto[];
  canMove: boolean;
  onMove: (to: StageDto) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const current = stages.find((s) => s.id === card.stageId);
  const ai = useContext(AiMarkersContext);
  const highlighted = Boolean(ai?.highlight && !ai.applications[card.id]?.stale && ai.applications[card.id]?.category === ai.highlight);
  return (
    <li
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ id: card.id, from: card.stageId }));
        e.dataTransfer.effectAllowed = 'move';
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      className={clsx(
        'group rounded-md border bg-surface p-3 shadow-sm transition-shadow',
        dragging ? 'border-brand-600 opacity-60' : highlighted ? 'border-brand-700 ring-2 ring-brand-200' : 'border-neutral-200 hover:shadow-md',
        canMove && 'cursor-grab active:cursor-grabbing',
      )}
    >
      <div className="flex items-start gap-2">
        <Avatar name={card.candidateName} size="sm" />
        <div className="min-w-0 flex-1">
          {/* Nom en premier, jamais tronqué sans alternative : le titre complet est dans la fiche. */}
          <Link
            href={`/app/applications/${card.id}`}
            className="block font-medium text-neutral-950 hover:text-brand-700 hover:underline"
          >
            {card.candidateName}
          </Link>
          {card.headline && <p className="truncate text-xs text-neutral-700" title={card.headline}>{card.headline}</p>}
        </div>
        {canMove && (
          <ActionMenu
            label={`Actions pour ${card.candidateName}`}
            trigger={
              <button
                type="button"
                className="grid size-7 shrink-0 place-items-center rounded-md text-neutral-600 hover:bg-neutral-100"
              >
                <span aria-hidden>⋯</span>
              </button>
            }
            sections={[
              {
                label: 'Déplacer vers…',
                items: stages
                  .filter((s) => s.id !== card.stageId)
                  .map((s) => ({
                    label: s.label,
                    onSelect: () => onMove(s),
                    danger: s.category === 'rejected',
                    disabled: s.category === 'hired' && current?.category !== 'offer',
                    hint: s.category === 'hired' && current?.category !== 'offer' ? 'Passer d’abord par « Offre »' : undefined,
                  })),
              },
            ]}
          />
        )}
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-neutral-600">
        {card.city && (
          <div>
            <dt className="sr-only">Ville</dt>
            <dd>{card.city}</dd>
          </div>
        )}
        {card.source && (
          <div>
            <dt className="sr-only">Source</dt>
            <dd>{card.source}</dd>
          </div>
        )}
        <div>
          <dt className="sr-only">Dans l’étape depuis</dt>
          <dd title={new Date(card.stageEnteredAt).toLocaleString('fr-FR')}>{formatRelative(card.stageEnteredAt)}</dd>
        </div>
      </dl>
      <AiMarker applicationId={card.id} />
      {card.tags.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1" aria-label="Étiquettes">
          {card.tags.map((t) => (
            <li key={t.id}>
              <Badge tone="neutral">{t.label}</Badge>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Column({
  jobId,
  column,
  stages,
  filters,
  canMove,
  onMove,
  onDropCard,
}: {
  jobId: string;
  column: PipelineDto['columns'][number];
  stages: StageDto[];
  filters: PipelineFilters;
  canMove: boolean;
  onMove: (card: ApplicationCardDto, to: StageDto) => void;
  onDropCard: (applicationId: string, fromStageId: string) => void;
}) {
  const [extra, setExtra] = useState<ApplicationCardDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(column.nextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const [over, setOver] = useState(false);

  // Nouvelle première page (refetch, filtres) : la pagination locale repart de zéro.
  useEffect(() => {
    setExtra([]);
    setCursor(column.nextCursor);
  }, [column]);

  const cards = [...column.cards, ...extra.filter((e) => !column.cards.some((c) => c.id === e.id))];
  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await api<Page<ApplicationCardDto>>(
        'GET',
        `/v1/jobs/${jobId}/applications${qs({ stageIds: column.stage.id, cursor, limit: 20, q: filters.q, sourceIds: filters.sourceIds, tagIds: filters.tagIds })}`,
      );
      setExtra((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  };

  const headingId = `col-${column.stage.id}`;
  return (
    <section
      aria-labelledby={headingId}
      onDragOver={(e) => {
        if (!canMove || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const raw = e.dataTransfer.getData(DRAG_TYPE);
        if (!raw) return;
        const { id, from } = JSON.parse(raw) as { id: string; from: string };
        onDropCard(id, from);
      }}
      className={clsx(
        'flex max-h-[calc(100vh-17rem)] w-72 shrink-0 flex-col rounded-lg border bg-neutral-100/60',
        over ? 'border-brand-600 bg-brand-50' : 'border-neutral-200',
      )}
    >
      <header className="flex items-center justify-between gap-2 border-b border-neutral-200 px-3 py-2">
        <h3 id={headingId} className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
          <span aria-hidden className={clsx('size-2 rounded-full', {
            'bg-info-700': STAGE_TONES[column.stage.category] === 'info',
            'bg-brand-700': STAGE_TONES[column.stage.category] === 'brand',
            'bg-warning-800': STAGE_TONES[column.stage.category] === 'warning',
            'bg-success-700': STAGE_TONES[column.stage.category] === 'success',
            'bg-neutral-500': STAGE_TONES[column.stage.category] === 'neutral',
          })} />
          {column.stage.label}
        </h3>
        <span className="tabular rounded-full bg-surface px-2 text-xs font-medium text-neutral-700" aria-label={`${column.count} candidature(s)`}>
          {column.count}
        </span>
      </header>
      <ol className="flex flex-1 flex-col gap-2 overflow-y-auto p-2" aria-label={`Candidatures — ${column.stage.label}`}>
        {cards.length === 0 && (
          <li className="rounded-md border border-dashed border-neutral-300 px-3 py-6 text-center text-xs text-neutral-600">
            {canMove ? 'Déposez une candidature ici' : 'Aucune candidature'}
          </li>
        )}
        {cards.map((card) => (
          <Card key={card.id} card={card} stages={stages} canMove={canMove} onMove={(to) => onMove(card, to)} />
        ))}
        {cursor && (
          <li>
            <Button variant="ghost" size="sm" className="w-full" loading={loadingMore} onClick={loadMore}>
              Afficher plus
            </Button>
          </li>
        )}
      </ol>
    </section>
  );
}

/** Vue Kanban par offre (US-05.1). */
export function Kanban({ jobId, filters, canMove }: { jobId: string; filters: PipelineFilters; canMove: boolean }) {
  const pipelineKey = ['jobs', jobId, 'pipeline', filters] as const;
  const pipeline = useQuery({
    queryKey: pipelineKey,
    queryFn: () =>
      api<PipelineDto>('GET', `/v1/jobs/${jobId}/pipeline${qs({ q: filters.q, sourceIds: filters.sourceIds, tagIds: filters.tagIds })}`),
    placeholderData: (prev) => prev,
  });
  const mover = useMoveApplication(jobId, pipelineKey);

  if (pipeline.isPending) {
    return (
      <div className="flex gap-3 overflow-hidden">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-80 w-72 shrink-0" />
        ))}
      </div>
    );
  }
  if (pipeline.error) return <Alert title="Chargement du pipeline impossible">{pipeline.error.message}</Alert>;

  const stages = pipeline.data.columns.map((c) => c.stage);
  const total = pipeline.data.columns.reduce((n, c) => n + c.count, 0);
  const findCard = (id: string) => pipeline.data.columns.flatMap((c) => c.cards).find((c) => c.id === id);
  const filtered = Boolean(filters.q || filters.sourceIds.length || filters.tagIds.length);

  if (total === 0 && !filtered) {
    return (
      <EmptyState
        title="Aucune candidature pour cette offre"
        description="Les candidatures reçues via la page carrière ou ajoutées manuellement apparaîtront ici."
        action={
          <Link href={`/app/candidates/new?jobId=${jobId}`} className="text-sm font-medium text-brand-700 underline">
            Ajouter un candidat
          </Link>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {mover.error && (
        <Alert>
          <span className="flex items-center justify-between gap-3">
            {mover.error}
            <button type="button" className="font-medium underline" onClick={mover.clearError}>
              Fermer
            </button>
          </span>
        </Alert>
      )}
      <p className="sr-only" aria-live="polite">
        {mover.isPending ? 'Déplacement en cours…' : ''}
      </p>
      {total === 0 && filtered && <p className="text-sm text-neutral-700">Aucune candidature ne correspond à ces filtres.</p>}
      <div className="-mx-8 flex gap-3 overflow-x-auto px-8 pb-4">
        {pipeline.data.columns.map((column) => (
          <Column
            key={column.stage.id}
            jobId={jobId}
            column={column}
            stages={stages}
            filters={filters}
            canMove={canMove}
            onMove={(card, to) =>
              mover.move({ applicationId: card.id, candidateName: card.candidateName, version: card.version, fromStageId: card.stageId, to })
            }
            onDropCard={(applicationId, fromStageId) => {
              const card = findCard(applicationId);
              if (!card) return;
              mover.move({ applicationId, candidateName: card.candidateName, version: card.version, fromStageId, to: column.stage });
            }}
          />
        ))}
      </div>
      <ReasonDialog
        stage={mover.pendingReason?.to ?? null}
        candidateName={mover.pendingReason?.candidateName ?? ''}
        pending={mover.isPending}
        onCancel={mover.cancelReason}
        onConfirm={mover.confirmReason}
      />
    </div>
  );
}
