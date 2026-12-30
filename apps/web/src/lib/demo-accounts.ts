/** Comptes de démo créés par `pnpm db:seed` (garder synchronisé avec apps/api/src/scripts/seed.ts). */
export const DEMO_PASSWORD = 'demo-talentflow';

export const DEMO_ACCOUNTS = [
  { key: 'admin', email: 'admin@demo.test', label: 'Admin', name: 'Sophie Bernard' },
  { key: 'recruiter', email: 'recruteur@demo.test', label: 'Recruteur', name: 'Karim Haddad' },
  { key: 'hiring_manager', email: 'manager@demo.test', label: 'Hiring Manager', name: 'Julie Moreau' },
  { key: 'interviewer', email: 'interviewer@demo.test', label: 'Interviewer', name: 'Thomas Petit' },
] as const;

export type DemoAccountKey = (typeof DEMO_ACCOUNTS)[number]['key'];
