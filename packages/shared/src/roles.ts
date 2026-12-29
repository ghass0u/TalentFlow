/**
 * Rôles prédéfinis V1 (PRD §2). Le rôle seul ne suffit pas : chaque action est
 * aussi contrôlée par le scope (tenant, offres assignées, entretiens assignés).
 */
export const ROLES = ['admin', 'recruiter', 'hiring_manager', 'interviewer'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  recruiter: 'Recruteur',
  hiring_manager: 'Hiring Manager',
  interviewer: 'Interviewer',
};

export const MEMBERSHIP_STATUSES = ['active', 'disabled'] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const INVITATION_STATUSES = ['pending', 'accepted', 'revoked', 'expired'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];
