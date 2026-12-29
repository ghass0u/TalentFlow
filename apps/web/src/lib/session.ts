'use client';

import { useQuery } from '@tanstack/react-query';
import type { MeDto, Permission } from '@talentflow/shared';
import { api } from './api';

export const meQueryKey = ['me'] as const;

export function useMe() {
  return useQuery({ queryKey: meQueryKey, queryFn: () => api<MeDto>('GET', '/v1/me') });
}

/** Pour l'affichage uniquement : l'API reste seule juge des droits. */
export function hasPermission(me: MeDto | undefined, permission: Permission): boolean {
  return Boolean(me?.permissions.includes(permission));
}
