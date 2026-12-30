import { z } from 'zod';
import { CURRENCIES, EMPLOYMENT_TYPES, SALARY_PERIODS, WITHDRAWAL_REASONS, REJECTION_REASONS } from './recruiting';

// ─── Offres d'embauche (Lot 5, EP-13) ──────────────────────────────────────────

export const OFFER_STATUSES = ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'declined', 'withdrawn', 'expired'] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];
export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  draft: 'Brouillon',
  pending_approval: 'En validation',
  approved: 'Validée',
  sent: 'Envoyée',
  accepted: 'Acceptée',
  declined: 'Refusée par le candidat',
  withdrawn: 'Retirée',
  expired: 'Expirée',
};
/** Une offre dans l'un de ces statuts est terminée : plus aucune modification. */
export const FINAL_OFFER_STATUSES: readonly OfferStatus[] = ['accepted', 'declined', 'withdrawn', 'expired'];
/** Statuts « en cours » : une seule offre en cours par candidature. */
export const OPEN_OFFER_STATUSES: readonly OfferStatus[] = ['draft', 'pending_approval', 'approved', 'sent'];

export const OFFER_SEND_CHANNELS = ['email', 'hand', 'esign', 'other'] as const;
export type OfferSendChannel = (typeof OFFER_SEND_CHANNELS)[number];
export const OFFER_SEND_CHANNEL_LABELS: Record<OfferSendChannel, string> = {
  email: 'Email depuis ma messagerie',
  hand: 'Remise en main propre',
  esign: 'Outil de signature électronique',
  other: 'Autre',
};

export const OFFER_DECLINE_REASONS = {
  compensation: 'Rémunération ou conditions',
  accepted_other_offer: 'A accepté une autre offre',
  role_mismatch: 'Le poste ne correspond plus à ses attentes',
  personal_reasons: 'Raisons personnelles',
  no_response: 'Sans réponse de la personne',
  other: 'Autre',
} as const;
export type OfferDeclineReason = keyof typeof OFFER_DECLINE_REASONS;
/** Le refus d'une offre clôt la candidature en « Retirée » avec un motif équivalent. */
export const DECLINE_TO_WITHDRAWAL: Record<OfferDeclineReason, keyof typeof WITHDRAWAL_REASONS> = {
  compensation: 'other',
  accepted_other_offer: 'accepted_other_offer',
  role_mismatch: 'no_longer_interested',
  personal_reasons: 'personal_reasons',
  no_response: 'no_response',
  other: 'other',
};

export const OFFER_WITHDRAW_REASONS = {
  position_cancelled: 'Recrutement annulé',
  position_filled: 'Poste pourvu par ailleurs',
  terms_changed: 'Conditions à revoir entièrement',
  other: 'Autre',
} as const;

const money = z.coerce
  .number({ message: 'Montant requis' })
  .int('Montant entier attendu')
  .nonnegative('Montant positif attendu')
  .max(10_000_000, 'Montant trop élevé');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date requise (AAAA-MM-JJ)');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères maximum`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

/** Conditions d'une version d'offre. Changer une condition crée une nouvelle version. */
export const offerTermsSchema = z
  .object({
    salaryAmount: money,
    currency: z.enum(CURRENCIES, { message: 'Devise requise' }),
    salaryPeriod: z.enum(SALARY_PERIODS, { message: 'Périodicité requise' }),
    variableAmount: z
      .union([money, z.literal(''), z.null()])
      .transform((v) => (v === '' ? null : v))
      .optional(),
    contractType: z.enum(EMPLOYMENT_TYPES, { message: 'Type de contrat requis' }),
    startDate: isoDate,
    validUntil: isoDate,
    location: optionalText(160),
    benefits: optionalText(2000),
    note: optionalText(1000),
  })
  .refine((v) => v.validUntil >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), {
    path: ['validUntil'],
    message: 'Date limite déjà passée',
  });
export type OfferTermsInput = z.infer<typeof offerTermsSchema>;

export const createOfferSchema = offerTermsSchema;
export const updateOfferSchema = z.object({ terms: offerTermsSchema, expectedVersion: z.number().int().nonnegative() });
export type UpdateOfferInput = z.infer<typeof updateOfferSchema>;

const versioned = { expectedVersion: z.number().int().nonnegative() };
export const offerApprovalSchema = z.object({ ...versioned, decision: z.enum(['approve', 'reject']), comment: optionalText(1000) }).superRefine((v, ctx) => {
  if (v.decision === 'reject' && !v.comment) ctx.addIssue({ code: 'custom', path: ['comment'], message: 'Indiquez ce qui doit être revu' });
});
export const offerSendSchema = z.object({ ...versioned, channel: z.enum(OFFER_SEND_CHANNELS), sentOn: isoDate });
export const offerOutcomeSchema = z
  .object({
    ...versioned,
    outcome: z.enum(['accepted', 'declined']),
    decidedOn: isoDate,
    declineReason: z.string().max(64).optional(),
    comment: optionalText(1000),
  })
  .superRefine((v, ctx) => {
    if (v.outcome === 'declined' && !(v.declineReason && v.declineReason in OFFER_DECLINE_REASONS)) {
      ctx.addIssue({ code: 'custom', path: ['declineReason'], message: 'Motif requis' });
    }
  });
export const offerWithdrawSchema = z
  .object({ ...versioned, reason: z.string().max(64), comment: optionalText(1000) })
  .refine((v) => v.reason in OFFER_WITHDRAW_REASONS, { path: ['reason'], message: 'Motif requis' });
export type OfferApprovalInput = z.infer<typeof offerApprovalSchema>;
export type OfferSendInput = z.infer<typeof offerSendSchema>;
export type OfferOutcomeInput = z.infer<typeof offerOutcomeSchema>;
export type OfferWithdrawInput = z.infer<typeof offerWithdrawSchema>;

// ─── Clôture du recrutement (US-13.2) ──────────────────────────────────────────

export const JOB_CLOSE_REASONS = {
  filled: 'Poste pourvu',
  cancelled: 'Recrutement annulé',
  postponed: 'Recrutement reporté',
  other: 'Autre',
} as const;
export type JobCloseReason = keyof typeof JOB_CLOSE_REASONS;

/** Motif de refus proposé par défaut selon le motif de clôture. */
export const CLOSE_REASON_TO_REJECTION: Record<JobCloseReason, keyof typeof REJECTION_REASONS> = {
  filled: 'position_filled',
  cancelled: 'job_cancelled',
  postponed: 'job_cancelled',
  other: 'other',
};

export const closureDecisionSchema = z.discriminatedUnion('action', [
  z.object({ applicationId: z.uuid(), action: z.literal('keep') }),
  z.object({
    applicationId: z.uuid(),
    action: z.literal('reject'),
    reason: z.string().max(64).refine((r) => r in REJECTION_REASONS, 'Motif requis'),
    /** Modèle d'email à envoyer ; null = pas d'email (refus déjà communiqué autrement). */
    templateId: z.uuid().nullable(),
  }),
]);
export type ClosureDecision = z.infer<typeof closureDecisionSchema>;

export const closeJobWithDecisionsSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  reasonCode: z.enum(Object.keys(JOB_CLOSE_REASONS) as [JobCloseReason, ...JobCloseReason[]], { message: 'Motif requis' }),
  comment: optionalText(500),
  /** Une décision explicite par candidature encore active : aucun refus implicite. */
  decisions: z.array(closureDecisionSchema).max(500),
  /** Confirmation du récapitulatif (nombre de refus et d'emails). */
  confirm: z.literal(true, { message: 'Confirmation requise' }),
});
export type CloseJobWithDecisionsInput = z.infer<typeof closeJobWithDecisionsSchema>;

export const reopenJobSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(3, 'Motif requis').max(500),
});
export type ReopenJobInput = z.infer<typeof reopenJobSchema>;
