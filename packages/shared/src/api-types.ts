import type { InvitationStatus, MembershipStatus, Role } from './roles';

export interface ApiError {
  error: { code: string; message: string; fields?: Record<string, string[]>; meta?: Record<string, unknown> };
}

export interface TenantDto {
  id: string;
  name: string;
  slug: string;
  locale: 'fr' | 'en';
  timezone: string;
}

export interface MeDto {
  user: { id: string; email: string; name: string };
  tenant: TenantDto;
  role: Role;
  permissions: string[];
  tenants: { id: string; name: string; slug: string; role: Role }[];
}

export interface MemberDto {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
  status: MembershipStatus;
  joinedAt: string | null;
}

export interface InvitationDto {
  id: string;
  email: string;
  role: Role;
  status: InvitationStatus;
  expiresAt: string;
  createdAt: string;
}

export interface InvitationPreviewDto {
  organizationName: string;
  email: string;
  role: Role;
  accountExists: boolean;
}
