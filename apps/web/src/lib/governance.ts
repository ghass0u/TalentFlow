'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  AnalyticsDashboardDto,
  AuditEventDto,
  AutomationRuleDto,
  AutomationRunDto,
  CandidatePrivacyDto,
  ExportDto,
  NotificationDto,
  PrivacyNoticeDto,
  PrivacyOverviewDto,
  PrivacyRequestDto,
  PrivacySettingsDto,
  ReminderSettingsDto,
  RetentionTaskDto,
} from '@talentflow/shared';
import { api, qs } from './api';

export const govKeys = {
  analytics: (params: Record<string, string>) => ['analytics', params] as const,
  exports: ['exports'] as const,
  notifications: ['notifications'] as const,
  rules: ['automations', 'rules'] as const,
  runs: (id: string) => ['automations', 'rules', id, 'runs'] as const,
  reminders: ['automations', 'reminders'] as const,
  privacy: ['privacy'] as const,
  overview: ['privacy', 'overview'] as const,
  notice: ['privacy', 'notice'] as const,
  privacySettings: ['privacy', 'settings'] as const,
  tasks: ['privacy', 'tasks'] as const,
  requests: (status: string) => ['privacy', 'requests', status] as const,
  archive: (q: string) => ['privacy', 'archive', q] as const,
  candidatePrivacy: (id: string) => ['privacy', 'candidates', id] as const,
  audit: (params: Record<string, string>) => ['audit', params] as const,
};

export const useAnalytics = (params: Record<string, string>) =>
  useQuery({
    queryKey: govKeys.analytics(params),
    queryFn: () => api<AnalyticsDashboardDto>('GET', `/v1/analytics/dashboard${qs(params)}`),
    placeholderData: (prev) => prev,
  });

export const useExports = (enabled = true) =>
  useQuery({ queryKey: govKeys.exports, queryFn: () => api<ExportDto[]>('GET', '/v1/exports'), enabled });

export const useNotifications = () =>
  useQuery({
    queryKey: govKeys.notifications,
    queryFn: () => api<{ items: NotificationDto[]; unread: number }>('GET', '/v1/notifications'),
    refetchInterval: 60_000,
  });

export const useRules = () => useQuery({ queryKey: govKeys.rules, queryFn: () => api<AutomationRuleDto[]>('GET', '/v1/automations/rules') });
export const useRuns = (id: string) => useQuery({ queryKey: govKeys.runs(id), queryFn: () => api<AutomationRunDto[]>('GET', `/v1/automations/rules/${id}/runs`) });
export const useReminderSettings = () =>
  useQuery({ queryKey: govKeys.reminders, queryFn: () => api<ReminderSettingsDto>('GET', '/v1/automations/reminders') });

export const usePrivacyOverview = () => useQuery({ queryKey: govKeys.overview, queryFn: () => api<PrivacyOverviewDto>('GET', '/v1/privacy/overview') });
export const useNotice = () =>
  useQuery({
    queryKey: govKeys.notice,
    queryFn: () => api<PrivacyNoticeDto & { history: { version: number; publishedAt: string; publishedBy: string | null }[] }>('GET', '/v1/privacy/notice'),
  });
export const usePrivacySettings = () =>
  useQuery({ queryKey: govKeys.privacySettings, queryFn: () => api<PrivacySettingsDto>('GET', '/v1/privacy/settings') });
export const useRetentionTasks = (enabled = true) =>
  useQuery({ queryKey: govKeys.tasks, queryFn: () => api<RetentionTaskDto[]>('GET', '/v1/privacy/tasks'), enabled });
export const usePrivacyRequests = (status: 'open' | 'closed') =>
  useQuery({ queryKey: govKeys.requests(status), queryFn: () => api<PrivacyRequestDto[]>('GET', `/v1/privacy/requests?status=${status}`) });
export const useArchiveSearch = (q: string, enabled = true) =>
  useQuery({
    queryKey: govKeys.archive(q),
    queryFn: () => api<{ id: string; name: string; archivedAt: string }[]>('GET', `/v1/privacy/archive${qs({ q: q || undefined })}`),
    enabled,
  });
export const useCandidatePrivacy = (id: string, enabled = true) =>
  useQuery({ queryKey: govKeys.candidatePrivacy(id), queryFn: () => api<CandidatePrivacyDto>('GET', `/v1/privacy/candidates/${id}`), enabled });

export const useAuditEvents = (params: Record<string, string>) =>
  useQuery({
    queryKey: govKeys.audit(params),
    queryFn: () => api<{ items: AuditEventDto[]; nextCursor: string | null }>('GET', `/v1/audit-events${qs(params)}`),
  });

/** « 4,5 j » ; durées en jours avec une décimale. */
export const formatDays = (d: number | null) => (d === null ? '—' : `${d.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} j`);
export const formatPercent = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)} %`);
