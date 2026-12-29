'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  AiApplicationCopilotDto,
  AiCategory,
  AiPipelineSummaryDto,
  AiSettingsDto,
  AuditEventDto,
  InterviewGuideDto,
  RejectionDraftDto,
} from '@talentflow/shared';
import { api, qs } from './api';

export const aiKeys = {
  settings: ['ai', 'settings'] as const,
  application: (id: string) => ['ai', 'application', id] as const,
  guides: (id: string) => ['ai', 'application', id, 'guides'] as const,
  drafts: (id: string) => ['ai', 'application', id, 'drafts'] as const,
  interviewGuide: (id: string) => ['ai', 'interview', id, 'guide'] as const,
  summary: (jobId: string) => ['ai', 'summary', jobId] as const,
  audit: (params: Record<string, string>) => ['ai', 'audit', params] as const,
};

export const useAiSettings = (enabled = true) =>
  useQuery({ queryKey: aiKeys.settings, queryFn: () => api<AiSettingsDto>('GET', '/v1/ai/settings'), enabled, staleTime: 60_000 });

/** Rafraîchi tant qu'une analyse est en attente ou en cours. */
export const useApplicationCopilot = (applicationId: string, enabled = true) =>
  useQuery({
    queryKey: aiKeys.application(applicationId),
    queryFn: () => api<AiApplicationCopilotDto>('GET', `/v1/applications/${applicationId}/ai`),
    enabled,
    refetchInterval: (q) => (q.state.data?.current && ['queued', 'processing'].includes(q.state.data.current.status) ? 1500 : false),
  });

export const useGuides = (applicationId: string, enabled = true) =>
  useQuery({
    queryKey: aiKeys.guides(applicationId),
    queryFn: () => api<InterviewGuideDto[]>('GET', `/v1/applications/${applicationId}/ai/interview-guides`),
    enabled,
  });

export const useDrafts = (applicationId: string, enabled = true) =>
  useQuery({
    queryKey: aiKeys.drafts(applicationId),
    queryFn: () => api<RejectionDraftDto[]>('GET', `/v1/applications/${applicationId}/ai/rejection-drafts`),
    enabled,
  });

export const useInterviewGuide = (interviewId: string, enabled = true) =>
  useQuery({
    queryKey: aiKeys.interviewGuide(interviewId),
    queryFn: () => api<{ guide: InterviewGuideDto | null }>('GET', `/v1/interviews/${interviewId}/guide`),
    enabled,
  });

export type AiJobSummary = AiPipelineSummaryDto & { applications: Record<string, { category: AiCategory | null; status: string; stale: boolean }> };
export const useAiSummary = (jobId: string, enabled = true) =>
  useQuery({ queryKey: aiKeys.summary(jobId), queryFn: () => api<AiJobSummary>('GET', `/v1/jobs/${jobId}/ai-summary`), enabled });

export const useAiAudit = (params: Record<string, string>) =>
  useQuery({
    queryKey: aiKeys.audit(params),
    queryFn: () => api<{ items: AuditEventDto[]; nextCursor: string | null }>('GET', `/v1/ai/audit-events${qs(params)}`),
  });

/** Clé d'idempotence d'un envoi (une par intention d'envoi). */
export const idempotencyKey = () => `ui-${crypto.randomUUID()}`;
