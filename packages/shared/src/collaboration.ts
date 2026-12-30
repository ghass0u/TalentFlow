import { z } from 'zod';

// ─── Fuseaux horaires (US-07.1 : fuseau explicite, changement d'heure) ────────

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function wallClock(utcMs: number, tz: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), mi: get('minute') };
}

/**
 * Convertit une date et une heure « murales » dans un fuseau IANA en instant UTC.
 * Retourne null si l'heure n'existe pas ce jour-là (passage à l'heure d'été).
 * Pour une heure ambiguë (retour à l'heure d'hiver), la première occurrence est retenue.
 */
export function zonedTimeToUtc(date: string, time: string, tz: string): Date | null {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const asUtc = Date.UTC(y, m - 1, d, h, mi);
  const offsetAt = (ms: number) => {
    const w = wallClock(ms, tz);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) - ms;
  };
  // Deux candidats autour du changement d'heure : on garde celui qui retombe sur l'heure murale demandée.
  const candidates = [asUtc - offsetAt(asUtc - 12 * 3_600_000), asUtc - offsetAt(asUtc + 12 * 3_600_000)].sort((a, b) => a - b);
  for (const c of candidates) {
    const w = wallClock(c, tz);
    if (w.y === y && w.m === m && w.d === d && w.h === h && w.mi === mi) return new Date(c);
  }
  return null;
}

/** Date et heure murales d'un instant dans un fuseau (pour préremplir un formulaire). */
export function utcToZonedParts(iso: string, tz: string): { date: string; time: string } {
  const w = wallClock(new Date(iso).getTime(), tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { date: `${w.y}-${pad(w.m)}-${pad(w.d)}`, time: `${pad(w.h)}:${pad(w.mi)}` };
}

/** « mardi 12 janvier 2027 à 14:30 (Europe/Paris) » */
export function formatInZone(iso: string, tz: string, opts: { withZone?: boolean } = {}): string {
  const s = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' }).format(new Date(iso));
  return opts.withZone === false ? s : `${s} (${tz})`;
}

// ─── Équipe de recrutement (US-06.1) ──────────────────────────────────────────

export const addTeamMemberSchema = z.object({ userId: z.uuid('Membre requis') });

// ─── Entretiens (US-07.1) ─────────────────────────────────────────────────────

export const INTERVIEW_KINDS = ['phone', 'video', 'onsite', 'technical', 'case_study'] as const;
export type InterviewKind = (typeof INTERVIEW_KINDS)[number];
export const INTERVIEW_KIND_LABELS: Record<InterviewKind, string> = {
  phone: 'Téléphone',
  video: 'Visio',
  onsite: 'Sur site',
  technical: 'Entretien technique',
  case_study: 'Mise en situation',
};

export const INTERVIEW_STATUSES = ['scheduled', 'cancelled'] as const;
export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères maximum`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const interviewFields = {
  kind: z.enum(INTERVIEW_KINDS, { message: 'Type d’entretien requis' }),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date requise'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure requise'),
  durationMinutes: z.coerce
    .number({ message: 'Durée requise' })
    .int()
    .min(15, '15 minutes minimum')
    .max(480, '8 heures maximum'),
  timezone: z.string().refine(isValidTimeZone, 'Fuseau horaire inconnu'),
  location: optionalText(300),
  meetingUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || /^https:\/\/\S+$/.test(v), 'Lien https:// attendu')
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  instructions: optionalText(2000),
  participantIds: z.array(z.uuid()).min(1, 'Au moins un participant').max(10, '10 participants maximum'),
};

export const scheduleInterviewSchema = z.object(interviewFields);
export type ScheduleInterviewInput = z.infer<typeof scheduleInterviewSchema>;

export const rescheduleInterviewSchema = z.object({ ...interviewFields, version: z.number().int().nonnegative() });
export type RescheduleInterviewInput = z.infer<typeof rescheduleInterviewSchema>;

export const cancelInterviewSchema = z.object({
  reason: z.string().trim().min(1, 'Motif requis').max(500),
  version: z.number().int().nonnegative(),
});

export const conflictCheckSchema = z.object({
  date: interviewFields.date,
  time: interviewFields.time,
  durationMinutes: interviewFields.durationMinutes,
  timezone: interviewFields.timezone,
  participantIds: z.array(z.uuid()).max(10),
  excludeInterviewId: z.uuid().optional(),
});

// ─── Scorecards (US-06.2, PRD §3.3 F) ─────────────────────────────────────────

/** Échelle ancrée à trois niveaux, formulée sur des faits observés. */
export const SCORE_LEVELS = ['to_explore', 'meets', 'exceeds'] as const;
export type ScoreLevel = (typeof SCORE_LEVELS)[number];
export const SCORE_LEVEL_LABELS: Record<ScoreLevel, string> = {
  to_explore: 'À approfondir',
  meets: 'Conforme',
  exceeds: 'Dépasse les attentes',
};
/**
 * Ancrages génériques de l'échelle unique, partagés par les évaluations et les
 * guides d'entretien du Copilot. « Non évalué » = aucun niveau saisi.
 */
export const SCORE_LEVEL_ANCHORS: Record<ScoreLevel, string> = {
  to_explore: 'La réponse ne fournit pas encore d’élément exploitable, ou seulement des éléments incomplets.',
  meets: 'La réponse apporte des exemples précis et vérifiables liés au critère.',
  exceeds: 'Les exemples montrent une maîtrise au-delà du niveau décrit dans l’offre.',
};
export const NOT_EVALUATED_LABEL = 'Non évalué';

/** Avis humain facultatif : jamais calculé, jamais utilisé pour trier automatiquement. */
export const RECOMMENDATIONS = ['do_not_continue', 'unsure', 'continue'] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];
export const RECOMMENDATION_LABELS: Record<Recommendation, string> = {
  do_not_continue: 'Ne pas poursuivre',
  unsure: 'Réservé·e',
  continue: 'Poursuivre',
};

/**
 * Termes refusés dans un critère : un critère doit porter sur le poste, pas sur
 * la personne (PRD §3.3 F, §5.2 — pas d'attribut protégé ni d'inférence personnelle).
 */
const PROTECTED_TERMS = [
  'personnalit',
  'culture fit',
  'feeling',
  ' âge',
  'origine ethnique',
  'religio',
  'état de santé',
  'handicap',
  'grossesse',
  'enceinte',
  'nationalit',
  'apparence',
  'sexe',
  'orientation sexuelle',
  'situation familiale',
  'syndica',
  'opinion politique',
  'opinions politiques',
  // Copilot (spec §3.2, §10.4) : critères vagues ou subjectifs.
  'bonne énergie',
  'bonne présentation',
  'dynamisme',
  'jeune et dynamique',
  'locuteur natif',
  'locutrice native',
  'native speaker',
  'langue maternelle',
  'compatibilité culturelle',
];

export function protectedTermIn(text: string): string | null {
  const t = ` ${text.toLowerCase()} `;
  return PROTECTED_TERMS.find((term) => t.includes(term)) ?? null;
}

export const CRITERION_STAGES = ['both', 'screening', 'interview'] as const;

export const scorecardCriterionSchema = z.object({
  key: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .optional(),
  label: z
    .string()
    .trim()
    .min(2, 'Intitulé requis')
    .max(80, '80 caractères maximum')
    .refine((v) => !protectedTermIn(v), 'Ce critère ne porte pas sur le poste : reformulez-le en compétence observable.'),
  definition: z
    .string()
    .trim()
    .min(5, 'Décrivez ce qui est évalué')
    .max(300, '300 caractères maximum')
    .refine((v) => !protectedTermIn(v), 'Cette définition ne porte pas sur le poste : reformulez-la.'),
  /** Obligatoire (`required`) ou souhaitable : n'entraîne jamais de rejet automatique. */
  required: z.boolean(),
  /** Preuves attendues (spec Copilot §3.2) : ce qui, dans un dossier ou une réponse, documente le critère. */
  evidence: z
    .string()
    .trim()
    .max(300, '300 caractères maximum')
    .refine((v) => !protectedTermIn(v), 'Ces preuves ne portent pas sur le poste : reformulez-les.')
    .default(''),
  /** Étape où le critère est examiné : lecture du dossier, entretien, ou les deux. */
  stage: z.enum(CRITERION_STAGES).default('both'),
});
export type ScorecardCriterion = Required<z.output<typeof scorecardCriterionSchema>>;
export type CriterionStage = ScorecardCriterion['stage'];
export const CRITERION_STAGE_LABELS: Record<CriterionStage, string> = {
  screening: 'Lecture du dossier',
  interview: 'Entretien',
  both: 'Dossier et entretien',
};

/** Les grilles enregistrées avant le Copilot n'ont ni preuves ni étape. */
export function normalizeCriterion(c: Partial<ScorecardCriterion> & { key: string; label: string; definition: string; required: boolean }): ScorecardCriterion {
  return { key: c.key, label: c.label, definition: c.definition, required: c.required, evidence: c.evidence ?? '', stage: c.stage ?? 'both' };
}

export const updateScorecardTemplateSchema = z.object({
  criteria: z.array(scorecardCriterionSchema).min(1, 'Au moins un critère').max(12, '12 critères maximum'),
  hideFeedbackUntilSubmitted: z.boolean(),
});
export type UpdateScorecardTemplateInput = z.infer<typeof updateScorecardTemplateSchema>;

export const scorecardAnswersSchema = z.record(
  z.string().max(40),
  z.object({
    level: z.enum(SCORE_LEVELS).nullable().optional(),
    note: z.string().trim().max(1000, '1 000 caractères maximum').nullable().optional(),
  }),
);

export const saveScorecardSchema = z.object({
  answers: scorecardAnswersSchema,
  comment: z.string().trim().max(3000, '3 000 caractères maximum').nullable().optional(),
  recommendation: z.enum(RECOMMENDATIONS).nullable().optional(),
});
export type SaveScorecardInput = z.infer<typeof saveScorecardSchema>;

export const reopenScorecardSchema = z.object({ reason: z.string().trim().min(1, 'Motif requis').max(500) });

// ─── Commentaires (EP-06) ─────────────────────────────────────────────────────

/** team : équipe de l'offre (HM, interviewers concernés) ; private : notes privées TA (Admin, Recruteur). */
export const COMMENT_VISIBILITIES = ['team', 'private'] as const;
export type CommentVisibility = (typeof COMMENT_VISIBILITIES)[number];
export const COMMENT_VISIBILITY_LABELS: Record<CommentVisibility, string> = {
  team: 'Équipe',
  private: 'Note privée recrutement',
};

export const createCommentSchema = z.object({
  body: z.string().trim().min(1, 'Commentaire vide').max(5000, '5 000 caractères maximum'),
  visibility: z.enum(COMMENT_VISIBILITIES).default('team'),
});
export type CreateCommentInput = z.infer<typeof createCommentSchema>;
export const updateCommentSchema = z.object({ body: createCommentSchema.shape.body });

// ─── Modèles d'email et envoi (US-08.1) ───────────────────────────────────────

/** Variables autorisées dans un modèle : toute autre variable bloque l'envoi. */
export const TEMPLATE_VARIABLES = {
  'candidat.prenom': 'Prénom du candidat',
  'candidat.nom': 'Nom du candidat',
  'offre.titre': 'Intitulé de l’offre',
  'organisation.nom': 'Nom de l’organisation',
  'expediteur.nom': 'Votre nom',
  'entretien.date': 'Date et heure de l’entretien',
  'entretien.type': 'Type d’entretien',
  'entretien.lieu': 'Lieu ou lien de l’entretien',
} as const;
export type TemplateVariable = keyof typeof TEMPLATE_VARIABLES;

const VARIABLE_RE = /\{\{\s*([^{}\s]+)\s*\}\}/g;

export interface RenderResult {
  text: string;
  unknown: string[];
  missing: string[];
}

/** Résout les variables {{…}} ; signale les inconnues et celles sans valeur (US-08.1). */
export function renderTemplate(text: string, values: Partial<Record<TemplateVariable, string | null>>): RenderResult {
  const unknown = new Set<string>();
  const missing = new Set<string>();
  const out = text.replace(VARIABLE_RE, (match, name: string) => {
    if (!(name in TEMPLATE_VARIABLES)) {
      unknown.add(name);
      return match;
    }
    const value = values[name as TemplateVariable];
    if (value == null || value === '') {
      missing.add(name);
      return match;
    }
    return value;
  });
  return { text: out, unknown: [...unknown], missing: [...missing] };
}

export const emailTemplateSchema = z.object({
  name: z.string().trim().min(2, 'Nom requis').max(80),
  subject: z.string().trim().min(1, 'Objet requis').max(200),
  body: z.string().trim().min(1, 'Message requis').max(10000),
  active: z.boolean().default(true),
});
export type EmailTemplateInput = z.infer<typeof emailTemplateSchema>;
export const updateEmailTemplateSchema = emailTemplateSchema.partial().extend({ version: z.number().int().nonnegative() });

export const composeEmailSchema = z.object({
  templateId: z.uuid().nullable().optional(),
  interviewId: z.uuid().nullable().optional(),
  subject: z.string().trim().min(1, 'Objet requis').max(200),
  body: z.string().trim().min(1, 'Message requis').max(10000),
});
export type ComposeEmailInput = z.infer<typeof composeEmailSchema>;

export const COMMUNICATION_STATUSES = ['queued', 'sent', 'failed', 'delivered', 'bounced'] as const;
export type CommunicationStatus = (typeof COMMUNICATION_STATUSES)[number];
export const COMMUNICATION_STATUS_LABELS: Record<CommunicationStatus, string> = {
  queued: 'En cours d’envoi',
  sent: 'Envoyé',
  failed: 'Échec d’envoi',
  delivered: 'Remis',
  bounced: 'Non distribué',
};
