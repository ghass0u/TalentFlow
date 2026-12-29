'use client';

import { useQuery } from '@tanstack/react-query';
import type { ApplicationDetailDto, EmailTemplateDto, InterviewDto, ScorecardTemplateDto, TeamMemberDto } from '@talentflow/shared';
import { api } from './api';

export const collabKeys = {
  application: (id: string) => ['applications', id] as const,
  timeline: (id: string) => ['applications', id, 'timeline'] as const,
  comments: (id: string) => ['applications', id, 'comments'] as const,
  interviews: ['interviews'] as const,
  interview: (id: string) => ['interviews', id] as const,
  team: (jobId: string) => ['jobs', jobId, 'team'] as const,
  scorecardTemplate: (jobId: string) => ['jobs', jobId, 'scorecard-template'] as const,
  emailTemplates: ['email-templates'] as const,
};

export const useApplication = (id: string) =>
  useQuery({ queryKey: collabKeys.application(id), queryFn: () => api<ApplicationDetailDto>('GET', `/v1/applications/${id}`) });

export const useInterview = (id: string) =>
  useQuery({ queryKey: collabKeys.interview(id), queryFn: () => api<InterviewDto>('GET', `/v1/interviews/${id}`) });

export const useTeam = (jobId: string) =>
  useQuery({ queryKey: collabKeys.team(jobId), queryFn: () => api<TeamMemberDto[]>('GET', `/v1/jobs/${jobId}/team`) });

export const useScorecardTemplate = (jobId: string) =>
  useQuery({ queryKey: collabKeys.scorecardTemplate(jobId), queryFn: () => api<ScorecardTemplateDto>('GET', `/v1/jobs/${jobId}/scorecard-template`) });

export const useEmailTemplates = (enabled = true) =>
  useQuery({ queryKey: collabKeys.emailTemplates, queryFn: () => api<EmailTemplateDto[]>('GET', '/v1/email-templates'), enabled });

/** Fuseaux proposés : celui du navigateur en premier, puis les plus courants. */
export function timezoneOptions(current?: string) {
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const common = ['Europe/Paris', 'Europe/London', 'Europe/Brussels', 'Europe/Zurich', 'Europe/Madrid', 'Europe/Berlin', 'America/Montreal', 'America/New_York', 'Africa/Casablanca', 'Africa/Tunis', 'Africa/Dakar', 'Indian/Reunion', 'America/Martinique', 'UTC'];
  return [...new Set([current, browser, ...common].filter((v): v is string => Boolean(v)))].map((tz) => ({ value: tz, label: tz.replace('_', ' ') }));
}

/** « mar. 12 janv. · 14:30–15:15 » dans le fuseau de l'entretien. */
export function formatInterviewSlot(startAt: string, endAt: string, timezone: string, withZone = true) {
  const day = new Intl.DateTimeFormat('fr-FR', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(startAt));
  const time = (iso: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `${day} · ${time(startAt)}–${time(endAt)}${withZone && timezone !== local ? ` (${timezone})` : ''}`;
}
