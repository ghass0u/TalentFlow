import type { Role } from './roles';

/**
 * Permissions par rôle (matrice RBAC §2.2). Le rôle ne suffit pas : l'API
 * applique en plus un scope (ex. un Hiring Manager ne voit que les offres qui
 * lui sont assignées). Source de vérité unique : l'API contrôle côté serveur, le
 * front ne s'en sert que pour adapter l'affichage.
 *
 * Écart assumé avec la matrice du PRD : l'Admin dispose aussi des droits du
 * Recruteur sur les offres, candidats et pipeline. Dans une PME, l'Admin qui
 * crée l'espace est souvent aussi la personne qui recrute.
 *
 * Lot 2 : toute personne participant à un entretien peut remplir sa scorecard,
 * y compris un Recruteur qui mène l'entretien RH (la matrice ne prévoit que la lecture).
 */
export const PERMISSIONS = {
  'tenant.settings.read': ['admin', 'recruiter'],
  'tenant.settings.update': ['admin'],
  'members.read': ['admin', 'recruiter'],
  'members.invite': ['admin'],
  'members.update_role': ['admin'],
  'members.disable': ['admin'],
  'audit.read': ['admin'],
  // Page « Tests et fonctionnalités » (guide de l'espace de démo) : affichage seulement, aucune donnée.
  'demo_guide.read': ['admin'],

  // Offres — Hiring Manager limité aux offres assignées (scope ASSIGNED_JOBS).
  'jobs.read': ['admin', 'recruiter', 'hiring_manager'],
  'jobs.create': ['admin', 'recruiter'],
  'jobs.update': ['admin', 'recruiter', 'hiring_manager'],
  'jobs.publish': ['admin', 'recruiter'],

  // Candidats et candidatures — Hiring Manager en lecture, sur ses offres, avec données minimisées.
  'candidates.read': ['admin', 'recruiter', 'hiring_manager'],
  'candidates.write': ['admin', 'recruiter'],
  'candidates.merge': ['admin', 'recruiter'],
  'applications.write': ['admin', 'recruiter'],
  'pipeline.move': ['admin', 'recruiter'],

  // Lot 2 — collaboration. Les scopes (offres assignées, entretiens assignés) sont appliqués par l'API.
  'jobs.team.manage': ['admin', 'recruiter'],
  'comments.write': ['admin', 'recruiter', 'hiring_manager', 'interviewer'],
  'notes.private': ['admin', 'recruiter'],
  'interviews.read': ['admin', 'recruiter', 'hiring_manager', 'interviewer'],
  'interviews.manage': ['admin', 'recruiter'],
  /** Remplir sa propre scorecard : réservé aux participants de l'entretien, quel que soit le rôle. */
  'scorecards.submit': ['admin', 'recruiter', 'hiring_manager', 'interviewer'],
  'scorecards.reopen': ['admin', 'recruiter'],
  'email_templates.manage': ['admin', 'recruiter'],
  'emails.send': ['admin', 'recruiter'],

  // Lot 3 — pilotage et conformité.
  /** Hiring Manager limité aux offres de son scope. */
  'analytics.read': ['admin', 'recruiter', 'hiring_manager'],
  'exports.create': ['admin', 'recruiter'],
  'automations.manage': ['admin', 'recruiter'],
  /** Écart assumé : le rôle « Privacy Admin » du PRD est porté par l'Admin. */
  'privacy.manage': ['admin'],
  /** Le Recruteur suit les statuts et enregistre les demandes (« exécution assistée »). */
  'privacy.read': ['admin', 'recruiter'],
  'privacy.requests.create': ['admin', 'recruiter'],

  // Copilot IA — Hiring Manager limité aux offres de son scope.
  'ai.settings.manage': ['admin'],
  'ai.screening.run': ['admin', 'recruiter', 'hiring_manager'],
  'ai.screening.review': ['admin', 'recruiter', 'hiring_manager'],
  /** Interviewer : uniquement le guide partagé de ses entretiens. */
  'ai.guides.manage': ['admin', 'recruiter', 'hiring_manager'],
  'ai.guides.read': ['admin', 'recruiter', 'hiring_manager', 'interviewer'],
  /** Écart assumé : pas de délégation au Hiring Manager pour les refus. */
  'ai.rejections.manage': ['admin', 'recruiter'],
  'ai.audit.read': ['admin', 'recruiter'],

  // Connecteurs (Lot 4) — chaque membre connecte son propre agenda ; Slack est réglé par l'Admin.
  'integrations.calendar.manage': ['admin', 'recruiter', 'hiring_manager', 'interviewer'],
  'integrations.slack.manage': ['admin'],

  // Offres d'embauche (Lot 5) — rémunération : Admin, Recruteur et Hiring Manager de l'offre uniquement.
  'offers.read': ['admin', 'recruiter', 'hiring_manager'],
  'offers.manage': ['admin', 'recruiter'],
  /** Validation : Hiring Manager de l'offre ou Admin, jamais l'auteur de la proposition. */
  'offers.approve': ['admin', 'hiring_manager'],
  /** Clôture avec décisions et réouverture contrôlée. */
  'jobs.close': ['admin', 'recruiter'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

/** Rôles qui voient toutes les offres du tenant (scope TENANT). */
export const TENANT_WIDE_RECRUITING_ROLES: readonly Role[] = ['admin', 'recruiter'];

/** Rôles qu'un Admin peut attribuer via invitation ou changement de rôle. */
export const ASSIGNABLE_ROLES: readonly Role[] = ['admin', 'recruiter', 'hiring_manager', 'interviewer'];
