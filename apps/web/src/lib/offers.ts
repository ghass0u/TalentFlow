'use client';

import { useQuery } from '@tanstack/react-query';
import type { ApplicationOffersDto, JobClosureDto } from '@talentflow/shared';
import { api } from './api';

export const offerKeys = {
  application: (id: string) => ['applications', id, 'offers'] as const,
  closure: (jobId: string) => ['jobs', jobId, 'closure'] as const,
};

export const useApplicationOffers = (applicationId: string, enabled = true) =>
  useQuery({
    queryKey: offerKeys.application(applicationId),
    queryFn: () => api<ApplicationOffersDto>('GET', `/v1/applications/${applicationId}/offers`),
    enabled,
    retry: false,
  });

export const useJobClosure = (jobId: string, enabled: boolean) =>
  useQuery({ queryKey: offerKeys.closure(jobId), queryFn: () => api<JobClosureDto>('GET', `/v1/jobs/${jobId}/closure`), enabled, staleTime: 0 });

/** Date du jour (fuseau du navigateur), au format AAAA-MM-JJ. */
export const today = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const formatMoney = (amount: number, currency: string) =>
  new Intl.NumberFormat('fr-FR', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);

export const formatDay = (iso: string) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
