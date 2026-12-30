import { z } from 'zod';

// ─── Offres ────────────────────────────────────────────────────────────────────

export const JOB_STATUSES = ['draft', 'open', 'paused', 'closed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  draft: 'Brouillon',
  open: 'Ouverte',
  paused: 'Suspendue',
  closed: 'Clôturée',
};

export const EMPLOYMENT_TYPES = ['cdi', 'cdd', 'internship', 'apprenticeship', 'freelance', 'temporary'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  cdi: 'CDI',
  cdd: 'CDD',
  internship: 'Stage',
  apprenticeship: 'Alternance',
  freelance: 'Freelance',
  temporary: 'Intérim',
};

export const WORKPLACE_TYPES = ['onsite', 'hybrid', 'remote'] as const;
export type WorkplaceType = (typeof WORKPLACE_TYPES)[number];
export const WORKPLACE_TYPE_LABELS: Record<WorkplaceType, string> = {
  onsite: 'Sur site',
  hybrid: 'Hybride',
  remote: 'Télétravail',
};

export const CURRENCIES = ['EUR', 'GBP', 'CHF', 'USD'] as const;
export const SALARY_PERIODS = ['yearly', 'monthly', 'daily', 'hourly'] as const;
export type SalaryPeriod = (typeof SALARY_PERIODS)[number];
export const SALARY_PERIOD_LABELS: Record<SalaryPeriod, string> = {
  yearly: 'par an',
  monthly: 'par mois',
  daily: 'par jour',
  hourly: 'par heure',
};

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères maximum`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const optionalMoney = z
  .union([z.number(), z.string()])
  .transform((v) => (v === '' || v === null ? null : Number(v)))
  .pipe(z.number().int('Montant entier attendu').nonnegative('Montant positif attendu').max(10_000_000).nullable())
  .nullable()
  .optional();

const optionalUuid = z
  .union([z.uuid(), z.literal('')])
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const jobFields = {
  title: z.string().trim().min(2, 'Titre requis').max(160, '160 caractères maximum'),
  department: optionalText(120),
  location: optionalText(160),
  workplaceType: z.enum(WORKPLACE_TYPES).nullable().optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES, { message: 'Type de contrat requis' }),
  /** Texte brut : rendu échappé, jamais interprété comme du HTML (protection XSS). */
  description: optionalText(20_000),
  salaryMin: optionalMoney,
  salaryMax: optionalMoney,
  currency: z.enum(CURRENCIES).nullable().optional(),
  salaryPeriod: z.enum(SALARY_PERIODS).nullable().optional(),
  hiringManagerId: optionalUuid,
  ownerId: optionalUuid,
  /** Nombre de postes à pourvoir (Lot 5). */
  openings: z.coerce.number().int('Nombre entier attendu').min(1, 'Au moins 1 poste').max(100, '100 postes maximum').optional(),
};

type SalaryShape = {
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string | null;
  salaryPeriod?: string | null;
};

/** Fourchette cohérente : min ≤ max, devise et périodicité explicites si un montant est saisi. */
function refineSalary<T extends SalaryShape>(v: T, ctx: z.RefinementCtx) {
  const hasAmount = v.salaryMin != null || v.salaryMax != null;
  if (v.salaryMin != null && v.salaryMax != null && v.salaryMin > v.salaryMax) {
    ctx.addIssue({ code: 'custom', path: ['salaryMax'], message: 'Le maximum doit être supérieur ou égal au minimum' });
  }
  if (hasAmount && !v.currency) ctx.addIssue({ code: 'custom', path: ['currency'], message: 'Devise requise' });
  if (hasAmount && !v.salaryPeriod) ctx.addIssue({ code: 'custom', path: ['salaryPeriod'], message: 'Périodicité requise' });
}

export const createJobSchema = z.object(jobFields).superRefine(refineSalary);
export type CreateJobInput = z.infer<typeof createJobSchema>;

/** Modification partielle : seule la relation min ≤ max est vérifiable ici ; l'API contrôle l'état final. */
export const updateJobSchema = z
  .object({ ...jobFields, version: z.number().int().nonnegative() })
  .partial()
  .required({ version: true })
  .refine((v) => v.salaryMin == null || v.salaryMax == null || v.salaryMin <= v.salaryMax, {
    path: ['salaryMax'],
    message: 'Le maximum doit être supérieur ou égal au minimum',
  });
export type UpdateJobInput = z.infer<typeof updateJobSchema>;

export const closeJobSchema = z.object({ reason: z.string().trim().min(1, 'Motif requis').max(500) });

// ─── Pipeline ──────────────────────────────────────────────────────────────────

/** Catégorie stable d'une étape : base des règles de transition et des analytics. */
export const STAGE_CATEGORIES = ['new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'] as const;
export type StageCategory = (typeof STAGE_CATEGORIES)[number];
export const TERMINAL_CATEGORIES: readonly StageCategory[] = ['hired', 'rejected', 'withdrawn'];

export const APPLICATION_STATUSES = ['active', 'hired', 'rejected', 'withdrawn'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  active: 'En cours',
  hired: 'Embauché·e',
  rejected: 'Refusée',
  withdrawn: 'Retirée',
};

/** Motifs standardisés, formulés de façon factuelle et non jugeante (PRD §3.1). */
export const REJECTION_REASONS = {
  requirements_not_met: 'Prérequis du poste non réunis',
  experience_level: 'Niveau d’expérience différent du besoin',
  conditions_mismatch: 'Conditions incompatibles (lieu, rémunération, disponibilité)',
  position_filled: 'Poste pourvu',
  job_cancelled: 'Recrutement annulé',
  other: 'Autre',
} as const;
export const WITHDRAWAL_REASONS = {
  accepted_other_offer: 'A accepté une autre offre',
  no_longer_interested: 'Ne souhaite plus poursuivre',
  no_response: 'Sans réponse de la personne',
  personal_reasons: 'Raisons personnelles',
  other: 'Autre',
} as const;
export type RejectionReason = keyof typeof REJECTION_REASONS;
export type WithdrawalReason = keyof typeof WITHDRAWAL_REASONS;

export const stageTransitionSchema = z.object({
  toStageId: z.uuid(),
  /** Verrou optimiste : version de la candidature lue par le client. */
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().max(64).optional(),
  comment: z.string().trim().max(1000, '1000 caractères maximum').optional(),
});
export type StageTransitionInput = z.infer<typeof stageTransitionSchema>;

// ─── Candidats ─────────────────────────────────────────────────────────────────

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => (v === '' ? null : v))
  .pipe(z.email('Adresse email invalide').max(254).nullable())
  .nullable()
  .optional();

const optionalHttpsUrl = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v))
  .pipe(
    z
      .url({ protocol: /^https$/, message: 'Lien https:// attendu' })
      .max(500)
      .nullable(),
  )
  .nullable()
  .optional();

const optionalPhone = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v.replace(/[\s.()-]/g, '')))
  .pipe(
    z
      .string()
      .regex(/^\+?[0-9]{6,15}$/, 'Numéro invalide (format international recommandé : +33…)')
      .nullable(),
  )
  .nullable()
  .optional();

export const candidateFields = {
  firstName: z.string().trim().min(1, 'Prénom requis').max(100),
  lastName: z.string().trim().min(1, 'Nom requis').max(100),
  email: optionalEmail,
  phone: optionalPhone,
  headline: optionalText(200),
  city: optionalText(120),
  country: optionalText(80),
  linkedinUrl: optionalHttpsUrl,
};

export const PRIVACY_INFO_STATUSES = ['informed', 'to_inform'] as const;
export type PrivacyInfoStatus = (typeof PRIVACY_INFO_STATUSES)[number];

/** Ajout manuel (US-03.2) : source et statut d'information RGPD obligatoires (US-11.1). */
export const createCandidateSchema = z.object({
  ...candidateFields,
  sourceId: z.uuid('Source requise'),
  jobId: optionalUuid,
  privacyInfoStatus: z.enum(PRIVACY_INFO_STATUSES, { message: 'Statut d’information requis' }),
});
export type CreateCandidateInput = z.infer<typeof createCandidateSchema>;

export const updateCandidateSchema = z
  .object({ ...candidateFields, version: z.number().int().nonnegative() })
  .partial()
  .required({ version: true });
export type UpdateCandidateInput = z.infer<typeof updateCandidateSchema>;

export const duplicateCheckSchema = z.object({
  email: optionalEmail,
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
});

export const addTagSchema = z.object({ label: z.string().trim().min(1, 'Étiquette requise').max(40, '40 caractères maximum') });

export const createApplicationSchema = z.object({ jobId: z.uuid(), sourceId: z.uuid() });

export const mergeCandidatesSchema = z.object({ duplicateId: z.uuid() });

/** Candidature publique depuis la page carrière (US-03.1) — champs limités au strict nécessaire. */
export const publicApplicationSchema = z.object({
  firstName: candidateFields.firstName,
  lastName: candidateFields.lastName,
  email: z.string().trim().toLowerCase().pipe(z.email('Adresse email invalide').max(254)),
  phone: optionalPhone,
  linkedinUrl: optionalHttpsUrl,
  /** Inclusion facultative dans le vivier, distincte du traitement de la candidature. */
  poolConsent: z
    .union([z.boolean(), z.literal('true'), z.literal('false'), z.literal('on'), z.literal('')])
    .transform((v) => v === true || v === 'true' || v === 'on')
    .optional(),
  /** Champ piège anti-spam : rempli, la soumission est ignorée en simulant un succès. */
  website: z.string().max(500).optional(),
  /** Canal de diffusion du lien suivi (Lot 4) ; inconnu, il est ignoré. */
  channel: z.string().max(40).optional(),
});
export type PublicApplicationInput = z.infer<typeof publicApplicationSchema>;

// ─── Documents ─────────────────────────────────────────────────────────────────

export const MAX_CV_BYTES = 20 * 1024 * 1024;
export const ACCEPTED_CV_MIME = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
} as const;
export type CvMimeType = keyof typeof ACCEPTED_CV_MIME;
