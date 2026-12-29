import { z } from 'zod';
import { protectedTermIn } from './collaboration';
import type { RejectionReason } from './recruiting';

/**
 * AI Recruiting Copilot (docs/AI_Recruiting_Copilot_Specification.md).
 *
 * Principes non négociables : aucune décision, aucun score, aucun classement.
 * Les catégories décrivent l'état des informations du dossier, jamais la valeur
 * de la personne. « Non trouvé » ne signifie jamais « compétence absente ».
 */

// ─── Observations par critère (spec §3.3) ────────────────────────────────────

export const EVIDENCE_STATUSES = ['documented', 'not_found', 'ambiguous', 'contradictory', 'not_applicable'] as const;
export type EvidenceStatus = (typeof EVIDENCE_STATUSES)[number];
export const EVIDENCE_STATUS_LABELS: Record<EvidenceStatus, string> = {
  documented: 'Élément documenté',
  not_found: 'Non trouvé dans les documents analysés',
  ambiguous: 'À clarifier',
  contradictory: 'Informations contradictoires : vérification requise',
  not_applicable: 'Non applicable',
};

// ─── Catégories opérationnelles (spec §3.4) ──────────────────────────────────

export const AI_CATEGORIES = ['documented', 'to_clarify', 'incomplete', 'human_check'] as const;
export type AiCategory = (typeof AI_CATEGORIES)[number];
export const AI_CATEGORY_LABELS: Record<AiCategory, string> = {
  documented: 'Éléments documentés',
  to_clarify: 'À clarifier',
  incomplete: 'Dossier incomplet',
  human_check: 'Vérification humaine requise',
};
export const AI_CATEGORY_DEFINITIONS: Record<AiCategory, { definition: string; action: string }> = {
  documented: {
    definition: 'Plusieurs éléments utiles ont été trouvés et sourcés dans le dossier.',
    action: 'Consultez les preuves et effectuez la revue.',
  },
  to_clarify: {
    definition: 'Des critères sont ambigus ou ne sont pas documentés dans les pièces analysées.',
    action: 'Préparez une demande de précision ou des questions d’entretien.',
  },
  incomplete: {
    definition: 'Aucun document exploitable : fichier manquant, illisible ou sans texte.',
    action: 'Ouvrez le dossier original et complétez la lecture manuellement.',
  },
  human_check: {
    definition: 'Contradiction, citation non vérifiable ou source insuffisante.',
    action: 'Examinez le document avant toute interprétation.',
  },
};

// ─── Exécutions (spec §3.8) ──────────────────────────────────────────────────

export const AI_RUN_STATUSES = ['queued', 'processing', 'ready_for_review', 'reviewed', 'failed', 'blocked_by_policy'] as const;
export type AiRunStatus = (typeof AI_RUN_STATUSES)[number];
export const AI_RUN_STATUS_LABELS: Record<AiRunStatus, string> = {
  queued: 'En attente',
  processing: 'Analyse en cours',
  ready_for_review: 'À revoir',
  reviewed: 'Revue effectuée',
  failed: 'Échec',
  blocked_by_policy: 'Bloquée par la politique',
};
export type StaleReason = 'criteria_changed' | 'documents_changed' | 'model_changed';
export const STALE_REASON_LABELS: Record<StaleReason, string> = {
  criteria_changed: 'Les critères de l’offre ont changé depuis cette analyse.',
  documents_changed: 'Les documents du dossier ont changé depuis cette analyse.',
  model_changed: 'Une nouvelle version du modèle ou des consignes est en service.',
};

// ─── Revue humaine (spec §3.7) ───────────────────────────────────────────────

export const AI_REVIEW_DECISIONS = ['confirmed', 'corrected', 'ignored'] as const;
export type AiReviewDecision = (typeof AI_REVIEW_DECISIONS)[number];
export const AI_REVIEW_DECISION_LABELS: Record<AiReviewDecision, string> = {
  confirmed: 'Confirmée',
  corrected: 'Corrigée',
  ignored: 'Ignorée',
};

export const aiReviewSchema = z
  .object({
    criterionKey: z.string().regex(/^[a-z0-9_]{1,40}$/),
    decision: z.enum(AI_REVIEW_DECISIONS),
    correction: z.string().trim().max(1000, '1 000 caractères maximum').optional(),
    correctedStatus: z.enum(EVIDENCE_STATUSES).optional(),
    comment: z.string().trim().max(500, '500 caractères maximum').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'corrected' && !v.correction) ctx.addIssue({ code: 'custom', path: ['correction'], message: 'Décrivez la correction' });
    for (const field of ['correction', 'comment'] as const) {
      const value = v[field];
      if (value && protectedTermIn(value)) {
        ctx.addIssue({ code: 'custom', path: [field], message: 'Ce texte porte sur la personne et non sur le poste : reformulez-le.' });
      }
    }
  });
export type AiReviewInput = z.infer<typeof aiReviewSchema>;

/** Clôture de la revue : la personne atteste avoir consulté le dossier original. */
export const completeAiReviewSchema = z.object({
  originalConsulted: z.literal(true, { error: 'Confirmez avoir consulté le dossier original' }),
});

// ─── Guides d'entretien (spec §4) ────────────────────────────────────────────

export const GUIDE_LANGUAGES = ['fr', 'en'] as const;
export type GuideLanguage = (typeof GUIDE_LANGUAGES)[number];
export const GUIDE_LANGUAGE_LABELS: Record<GuideLanguage, string> = { fr: 'Français', en: 'Anglais' };

export const QUESTION_TYPES = ['past_experience', 'situation', 'technical', 'clarification'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  past_experience: 'Expérience passée',
  situation: 'Mise en situation',
  technical: 'Technique',
  clarification: 'Clarification',
};

const guideText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(3, `${label} requis`)
    .max(max, `${max} caractères maximum`)
    .refine((v) => !protectedTermIn(v), 'Cette question ne porte pas sur le poste : reformulez-la sans donnée personnelle ni jugement.');

export const guideQuestionSchema = z.object({
  id: z.string().min(1).max(40),
  criterionKey: z.string().max(40).nullable(),
  type: z.enum(QUESTION_TYPES),
  /** Question commune à tous les candidats du poste et de l'étape (comparabilité). */
  core: z.boolean(),
  question: guideText(500, 'Question'),
  context: z.string().trim().max(500).nullable(),
  source: z.object({ documentId: z.string(), page: z.number().int().positive() }).nullable(),
  minutes: z.number().int().min(1).max(60),
  indicators: z.array(z.string().trim().min(2).max(200)).max(6),
});
export type GuideQuestion = z.infer<typeof guideQuestionSchema>;

export const generateGuideSchema = z.object({
  durationMinutes: z.number().int().min(15, '15 minutes minimum').max(180, '180 minutes maximum'),
  language: z.enum(GUIDE_LANGUAGES),
  interviewId: z.uuid().nullable().optional(),
});
export type GenerateGuideInput = z.infer<typeof generateGuideSchema>;

export const updateGuideSchema = z.object({
  expectedVersion: z.number().int().positive(),
  questions: z.array(guideQuestionSchema).min(1, 'Au moins une question').max(30, '30 questions maximum'),
});
export type UpdateGuideInput = z.infer<typeof updateGuideSchema>;

export const shareGuideSchema = z.object({ expectedVersion: z.number().int().positive(), interviewId: z.uuid() });

// ─── Brouillons de refus (spec §5) ───────────────────────────────────────────

export const DRAFT_REASONS = ['skill_not_demonstrated', 'experience_not_met', 'scope_mismatch', 'not_retained', 'position_closed', 'other'] as const;
export type DraftReason = (typeof DRAFT_REASONS)[number];
export const DRAFT_REASON_INFO: Record<DraftReason, { label: string; condition: string; needsCriterion: boolean; reinforced: boolean }> = {
  skill_not_demonstrated: {
    label: 'Compétence professionnelle spécifique non démontrée',
    condition: 'Le point a été évalué pendant le processus (entretien) et les éléments factuels justifient le constat.',
    needsCriterion: true,
    reinforced: false,
  },
  experience_not_met: {
    label: 'Expérience requise non réunie',
    condition: 'L’exigence est objective et le processus l’a confirmé.',
    needsCriterion: true,
    reinforced: false,
  },
  scope_mismatch: {
    label: 'Adéquation avec le périmètre du poste',
    condition: 'Le périmètre, les missions, le niveau ou les conditions du poste ont été évalués par une personne.',
    needsCriterion: false,
    reinforced: false,
  },
  not_retained: {
    label: 'Candidature non retenue à l’issue du processus',
    condition: 'Aucun motif détaillé n’est communiqué : réponse générique et respectueuse.',
    needsCriterion: false,
    reinforced: false,
  },
  position_closed: {
    label: 'Poste pourvu ou recrutement clôturé',
    condition: 'La fermeture du recrutement est confirmée.',
    needsCriterion: false,
    reinforced: false,
  },
  other: {
    label: 'Autre motif validé',
    condition: 'Motif rédigé et confirmé par une personne habilitée. Revue renforcée avant envoi.',
    needsCriterion: false,
    reinforced: true,
  },
};

/** Correspondance des motifs du pipeline (Lot 1) vers la taxonomie du Copilot : motif proposé, à confirmer. */
export const PIPELINE_REASON_TO_DRAFT: Record<RejectionReason, DraftReason> = {
  requirements_not_met: 'skill_not_demonstrated',
  experience_level: 'experience_not_met',
  conditions_mismatch: 'scope_mismatch',
  position_filled: 'position_closed',
  job_cancelled: 'position_closed',
  other: 'other',
};

export const DRAFT_STATUSES = ['draft', 'needs_revision', 'approved', 'sent', 'discarded'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];
export const DRAFT_STATUS_LABELS: Record<DraftStatus, string> = {
  draft: 'Brouillon',
  needs_revision: 'À réviser',
  approved: 'Approuvé, prêt à envoyer',
  sent: 'Envoyé',
  discarded: 'Abandonné',
};

const reasonFields = {
  reason: z.enum(DRAFT_REASONS),
  criterionKey: z.string().regex(/^[a-z0-9_]{1,40}$/).nullable().optional(),
  detail: z
    .string()
    .trim()
    .max(500, '500 caractères maximum')
    .refine((v) => !protectedTermIn(v), 'Ce motif porte sur la personne et non sur le poste : reformulez-le.')
    .nullable()
    .optional(),
  /** La personne confirme que le motif est exact et lié au poste ou à un fait vérifié du processus. */
  reasonConfirmed: z.literal(true, { error: 'Confirmez que le motif est exact et lié au poste' }),
};
function refineReason(v: { reason: DraftReason; criterionKey?: string | null; detail?: string | null }, ctx: z.RefinementCtx) {
  if (DRAFT_REASON_INFO[v.reason].needsCriterion && !v.criterionKey) {
    ctx.addIssue({ code: 'custom', path: ['criterionKey'], message: 'Choisissez le critère concerné' });
  }
  if (v.reason === 'other' && (!v.detail || v.detail.length < 10)) {
    ctx.addIssue({ code: 'custom', path: ['detail'], message: 'Rédigez le motif (10 caractères minimum)' });
  }
}

export const createRejectionDraftSchema = z
  .object({ ...reasonFields, language: z.enum(GUIDE_LANGUAGES), detailedFeedback: z.boolean() })
  .superRefine(refineReason);
export type CreateRejectionDraftInput = z.infer<typeof createRejectionDraftSchema>;

export const changeDraftReasonSchema = z.object({ ...reasonFields, expectedVersion: z.number().int().nonnegative() }).superRefine(refineReason);
export type ChangeDraftReasonInput = z.infer<typeof changeDraftReasonSchema>;

export const updateRejectionDraftSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  subject: z.string().trim().min(3, 'Objet requis').max(200),
  body: z
    .string()
    .trim()
    .min(20, 'Message trop court')
    .max(5000, '5 000 caractères maximum')
    .refine((v) => !protectedTermIn(v), 'Le message contient un jugement sur la personne ou une donnée sensible : reformulez-le.'),
});
export type UpdateRejectionDraftInput = z.infer<typeof updateRejectionDraftSchema>;

export const approveRejectionDraftSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  /** Destinataire, objet et contenu relus. */
  reviewed: z.literal(true, { error: 'Confirmez avoir relu le destinataire, l’objet et le message' }),
  /** Motif « Autre » : revue renforcée. */
  reinforcedReview: z.boolean().optional(),
});
export const sendRejectionDraftSchema = z.object({ expectedVersion: z.number().int().nonnegative() });

// ─── Paramètres et gouvernance (spec §7, §10) ────────────────────────────────

export const MISSING_NOTICE_POLICIES = ['block', 'review'] as const;
export type MissingNoticePolicy = (typeof MISSING_NOTICE_POLICIES)[number];
export const MISSING_NOTICE_POLICY_LABELS: Record<MissingNoticePolicy, string> = {
  block: 'Bloquer l’analyse tant que la personne n’a pas reçu la mention IA',
  review: 'Autoriser l’analyse en la signalant pour revue DPO',
};

export const aiSettingsSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  enabled: z.boolean(),
  missingNoticePolicy: z.enum(MISSING_NOTICE_POLICIES),
});
export type AiSettingsInput = z.infer<typeof aiSettingsSchema>;

/** Paragraphe ajouté à la notice candidat lors de l'activation du Copilot (US-AI-06.1). */
export function aiNoticeSection(organizationName: string): string {
  return [
    'Utilisation d’un outil d’aide à la lecture (IA)',
    `${organizationName} utilise un assistant qui aide l’équipe recrutement à lire les dossiers, à préparer les entretiens et à rédiger les réponses. Il relève dans votre CV les éléments liés aux critères du poste, en citant leur emplacement.`,
    'Cet outil ne prend aucune décision : il ne note pas, ne classe pas et ne refuse aucune candidature. Chaque analyse est relue par une personne, qui décide seule de la suite. Vos données ne servent pas à entraîner un modèle.',
    'Vous pouvez demander l’accès aux analyses vous concernant, leur rectification ou vous opposer à ce traitement, selon les modalités décrites ci-dessus.',
  ].join('\n\n');
}
export const AI_NOTICE_HEADING = 'Utilisation d’un outil d’aide à la lecture (IA)';
