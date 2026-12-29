'use client';

import { useQuery } from '@tanstack/react-query';
import type { JobDto, JobSummaryDto, MemberDto, MeDto, SourceDto, TagDto } from '@talentflow/shared';
import { api } from './api';

export const keys = {
  jobs: ['jobs'] as const,
  job: (id: string) => ['jobs', id] as const,
  pipeline: (id: string) => ['jobs', id, 'pipeline'] as const,
  candidates: ['candidates'] as const,
  candidate: (id: string) => ['candidates', id] as const,
  sources: ['sources'] as const,
  tags: ['tags'] as const,
  members: ['members'] as const,
};

export const useJobs = (enabled = true) =>
  useQuery({ queryKey: keys.jobs, queryFn: () => api<JobSummaryDto[]>('GET', '/v1/jobs'), enabled });
export const useJob = (id: string) => useQuery({ queryKey: keys.job(id), queryFn: () => api<JobDto>('GET', `/v1/jobs/${id}`) });
export const useSources = () =>
  useQuery({ queryKey: keys.sources, queryFn: () => api<SourceDto[]>('GET', '/v1/sources'), staleTime: 5 * 60_000 });
export const useTags = () => useQuery({ queryKey: keys.tags, queryFn: () => api<TagDto[]>('GET', '/v1/tags') });

/** Membres actifs (sélection du responsable / Hiring Manager). Réservé aux rôles qui gèrent les membres. */
export function useActiveMembers(me: MeDto | undefined) {
  const allowed = Boolean(me?.permissions.includes('members.read'));
  return useQuery({
    queryKey: keys.members,
    queryFn: () => api<MemberDto[]>('GET', `/v1/tenants/${me!.tenant.id}/members`),
    enabled: allowed,
    select: (members) => members.filter((m) => m.status === 'active'),
    staleTime: 60_000,
  });
}
