import { z } from 'zod';
import { ROLES } from './roles';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Adresse email invalide' }).max(254));

export const passwordSchema = z
  .string()
  .min(12, 'Au moins 12 caractères')
  .max(256, 'Mot de passe trop long');

export const personNameSchema = z.string().trim().min(1, 'Nom requis').max(120, '120 caractères maximum');

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Au moins 3 caractères')
  .max(48, '48 caractères maximum')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lettres minuscules, chiffres et tirets uniquement');

export const organizationNameSchema = z.string().trim().min(2, 'Au moins 2 caractères').max(120, '120 caractères maximum');

export const LOCALES = ['fr', 'en'] as const;
export const localeSchema = z.enum(LOCALES);

export const timezoneSchema = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Fuseau horaire IANA invalide' },
);

export const signupSchema = z.object({
  name: personNameSchema,
  email: emailSchema,
  password: passwordSchema,
  organizationName: organizationNameSchema,
  slug: slugSchema,
});
export type SignupInput = z.infer<typeof signupSchema>;

export const tokenSchema = z.object({ token: z.string().min(20).max(200) });

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(256),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const switchTenantSchema = z.object({ tenantId: z.uuid() });

export const updateTenantSchema = z
  .object({
    name: organizationNameSchema,
    timezone: timezoneSchema,
    locale: localeSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Aucune modification' });
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;

export const roleSchema = z.enum(ROLES);

export const inviteMemberSchema = z.object({ email: emailSchema, role: roleSchema });
export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

export const updateMemberRoleSchema = z.object({ role: roleSchema });

export const acceptInvitationSchema = z.object({
  token: z.string().min(20).max(200),
  /** Requis seulement si aucun compte n'existe encore pour l'email invité. */
  name: personNameSchema.optional(),
  password: passwordSchema.optional(),
});
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
