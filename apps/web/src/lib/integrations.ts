'use client';

import { useQuery } from '@tanstack/react-query';
import type { BusyDto, CalendarIntegrationDto, InterviewCalendarSyncDto, JobDistributionDto, SlackIntegrationDto } from '@talentflow/shared';
import { api, qs } from './api';

export const integrationKeys = {
  calendar: ['integrations', 'calendar'] as const,
  slack: ['integrations', 'slack'] as const,
  interviewSync: (id: string) => ['integrations', 'interview', id] as const,
  busy: (userIds: string[], from: string, to: string) => ['integrations', 'busy', userIds, from, to] as const,
  distribution: (jobId: string) => ['jobs', jobId, 'distribution'] as const,
};

export const useCalendarIntegration = () =>
  useQuery({ queryKey: integrationKeys.calendar, queryFn: () => api<CalendarIntegrationDto>('GET', '/v1/integrations/calendar') });

export const useSlackIntegration = (enabled = true) =>
  useQuery({ queryKey: integrationKeys.slack, queryFn: () => api<SlackIntegrationDto>('GET', '/v1/integrations/slack'), enabled });

/** Rafraîchi tant qu'une synchronisation est en attente. */
export const useInterviewCalendarSync = (interviewId: string) =>
  useQuery({
    queryKey: integrationKeys.interviewSync(interviewId),
    queryFn: () => api<InterviewCalendarSyncDto[]>('GET', `/v1/interviews/${interviewId}/calendar-sync`),
    refetchInterval: (q) => (q.state.data?.some((s) => s.status === 'pending' || s.status === 'retrying') ? 3000 : false),
  });

export const useBusy = (userIds: string[], from: string | null, to: string | null) =>
  useQuery({
    queryKey: integrationKeys.busy(userIds, from ?? '', to ?? ''),
    queryFn: () => api<BusyDto[]>('GET', `/v1/calendar/busy${qs({ userIds: userIds.join(','), from, to })}`),
    enabled: userIds.length > 0 && Boolean(from && to),
    staleTime: 60_000,
  });

export const useDistribution = (jobId: string) =>
  useQuery({ queryKey: integrationKeys.distribution(jobId), queryFn: () => api<JobDistributionDto>('GET', `/v1/jobs/${jobId}/distribution`) });

/** Démarre OAuth : le navigateur part vers l'écran du fournisseur (simulé). */
export async function startConnect(provider: string) {
  const { authorizeUrl } = await api<{ authorizeUrl: string }>('POST', `/v1/integrations/${provider}/connect`);
  window.location.assign(authorizeUrl);
}
