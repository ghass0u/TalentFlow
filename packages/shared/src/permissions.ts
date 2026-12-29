import type { Role } from './roles';

/**
 * Permissions au niveau du tenant (matrice RBAC §2.2). Les permissions dépendant
 * d'un scope (offres / entretiens assignés) seront ajoutées avec leurs epics.
 * Source de vérité unique : l'API applique ces règles côté serveur, le front
 * ne s'en sert que pour adapter l'affichage.
 */
export const PERMISSIONS = {
  'tenant.settings.read': ['admin', 'recruiter'],
  'tenant.settings.update': ['admin'],
  'members.read': ['admin', 'recruiter'],
  'members.invite': ['admin'],
  'members.update_role': ['admin'],
  'members.disable': ['admin'],
  'audit.read': ['admin'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

/** Rôles qu'un Admin peut attribuer via invitation ou changement de rôle. */
export const ASSIGNABLE_ROLES: readonly Role[] = ['admin', 'recruiter', 'hiring_manager', 'interviewer'];
