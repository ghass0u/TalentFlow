import {
  APPLICATION_STATUS_LABELS,
  JOB_STATUS_LABELS,
  type ApplicationStatus,
  type JobStatus,
  type StageCategory,
} from '@talentflow/shared';
import { Badge } from '@/components/ui/feedback';

/**
 * Mapping central statut → ton (PRD §3.3 C). Le libellé texte est toujours
 * affiché ; la couleur n'est qu'un renfort.
 */
const JOB_TONES: Record<JobStatus, 'neutral' | 'success' | 'warning' | 'info'> = {
  draft: 'neutral',
  open: 'success',
  paused: 'warning',
  closed: 'info',
};
const APPLICATION_TONES: Record<ApplicationStatus, 'brand' | 'success' | 'neutral' | 'warning'> = {
  active: 'brand',
  hired: 'success',
  rejected: 'neutral',
  withdrawn: 'warning',
};
export const STAGE_TONES: Record<StageCategory, 'neutral' | 'info' | 'brand' | 'warning' | 'success'> = {
  new: 'info',
  screening: 'info',
  interview: 'brand',
  offer: 'warning',
  hired: 'success',
  rejected: 'neutral',
  withdrawn: 'neutral',
};

export function JobStatusBadge({ status }: { status: JobStatus }) {
  return <Badge tone={JOB_TONES[status]}>{JOB_STATUS_LABELS[status]}</Badge>;
}

export function ApplicationStatusBadge({ status }: { status: ApplicationStatus }) {
  return <Badge tone={APPLICATION_TONES[status]}>{APPLICATION_STATUS_LABELS[status]}</Badge>;
}

export function StageBadge({ label, category }: { label: string; category: StageCategory }) {
  return <Badge tone={STAGE_TONES[category]}>{label}</Badge>;
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' | 'lg' }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  const sizes = { sm: 'size-7 text-xs', md: 'size-9 text-sm', lg: 'size-14 text-lg' };
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center rounded-full bg-brand-100 font-semibold text-brand-900 ${sizes[size]}`}>
      {initials}
    </span>
  );
}
