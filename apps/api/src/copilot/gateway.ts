import { z } from 'zod';
import {
  EVIDENCE_STATUSES,
  QUESTION_TYPES,
  protectedTermIn,
  type AiCategory,
  type EvidenceStatus,
  type GuideQuestion,
} from '@talentflow/shared';
import { normalizeForMatch } from './extraction';
import type { ProviderCriterion } from './provider';

/**
 * Passerelle IA (spec §8.1, §8.3) : tout ce qui sort du modèle est validé ici
 * avant d'être enregistré ou affiché.
 * - schéma strict, énumérations fermées (pas de « not_met ») ;
 * - aucun champ de score, rang, probabilité ou décision ;
 * - chaque citation est recherchée dans le texte source ;
 * - aucune inférence d'attribut sensible ;
 * - la catégorie est calculée côté serveur, jamais reprise du modèle.
 */

/** Champs qu'un modèle ne doit jamais renvoyer : leur présence bloque la sortie. */
const FORBIDDEN_KEYS = /^(score|scores|rank|ranking|rating|fit|fit_score|probability|likelihood|decision|recommendation|reject|rejected|grade|note_globale)$/i;

/** Inférences sur la personne : bloquées en plus des termes protégés des grilles. */
const SENSITIVE_INFERENCES = [
  /\b(?:a|de|environ) \d{2} ?ans\b(?! d)/,
  /\bages?\b|\bagees?\b/,
  /\bjeune/,
  /\b(?:mere|pere) de\b/,
  /\benfants?\b/,
  /\bcelibataire\b/,
  /\b(?:femme|homme)s?\b/,
  /ethni/,
  /\bconfession/,
  /\bmaladie/,
];

export function sensitiveContent(text: string): string | null {
  const term = protectedTermIn(text);
  if (term) return term.trim();
  const normalized = normalizeForMatch(text);
  const hit = SENSITIVE_INFERENCES.find((r) => r.test(normalized));
  return hit ? hit.source : null;
}

function findForbiddenKey(value: unknown, path = ''): string | null {
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const found = findForbiddenKey(v, `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.test(k)) return `${path}.${k}`;
      const found = findForbiddenKey(v, `${path}.${k}`);
      if (found) return found;
    }
  }
  return null;
}

export class OutputBlocked extends Error {
  constructor(
    readonly code: 'FORBIDDEN_FIELD' | 'SENSITIVE_INFERENCE',
    readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}
export class OutputInvalid extends Error {}

// ─── Screening ───────────────────────────────────────────────────────────────

const evidenceSchema = z.object({ document_id: z.string(), page: z.number().int().positive(), quote: z.string().min(1).max(600) });
const screeningSchema = z.object({
  summary: z.array(z.object({ text: z.string().min(1).max(500), criterion_id: z.string().nullable().optional(), evidence: z.array(evidenceSchema).max(5).default([]) })).max(8).default([]),
  criterion_assessments: z.array(
    z.object({
      criterion_id: z.string(),
      evidence_status: z.enum(EVIDENCE_STATUSES),
      observation: z.string().min(1).max(600),
      evidence: z.array(evidenceSchema).max(5).default([]),
      limitations: z.array(z.string().max(300)).max(5).default([]),
    }),
  ),
});

export interface StoredEvidence {
  documentId: string;
  page: number;
  quote: string;
  verified: boolean;
}
export interface StoredAssessment {
  criterionKey: string;
  evidenceStatus: EvidenceStatus;
  observation: string;
  evidence: StoredEvidence[];
  limitations: string[];
}
export interface ScreeningOutput {
  summary: { text: string; criterionKey: string | null; evidence: StoredEvidence[] }[];
  assessments: StoredAssessment[];
}

export interface ScreeningValidation {
  output: ScreeningOutput;
  category: AiCategory;
  limitations: string[];
}

export function validateScreening(
  raw: unknown,
  criteria: ProviderCriterion[],
  documents: { id: string; pages: string[] }[],
): ScreeningValidation {
  const forbidden = findForbiddenKey(raw);
  if (forbidden) throw new OutputBlocked('FORBIDDEN_FIELD', forbidden);
  const parsed = screeningSchema.safeParse(raw);
  if (!parsed.success) throw new OutputInvalid(parsed.error.issues[0]?.message ?? 'Sortie invalide');

  const texts = new Map(documents.map((d) => [d.id, d.pages.map(normalizeForMatch)]));
  const verify = (e: z.infer<typeof evidenceSchema>): StoredEvidence => {
    const page = texts.get(e.document_id)?.[e.page - 1];
    const quote = e.quote.trim();
    return { documentId: e.document_id, page: e.page, quote, verified: !!page && page.includes(normalizeForMatch(quote)) };
  };
  const limitations: string[] = [];
  let needsHuman = false;

  const byKey = new Map(parsed.data.criterion_assessments.map((a) => [a.criterion_id, a]));
  const assessments: StoredAssessment[] = criteria.map((c) => {
    const a = byKey.get(c.key);
    if (!a) {
      needsHuman = true;
      return {
        criterionKey: c.key,
        evidenceStatus: 'ambiguous',
        observation: 'Critère non traité par l’analyse : vérification humaine requise.',
        evidence: [],
        limitations: ['Aucune sortie pour ce critère.'],
      };
    }
    for (const text of [a.observation, ...a.limitations]) {
      const hit = sensitiveContent(text);
      if (hit) throw new OutputBlocked('SENSITIVE_INFERENCE', `${c.key}: ${hit}`);
    }
    const evidence = a.evidence.filter((e) => texts.has(e.document_id)).map(verify);
    const own = [...a.limitations];
    let status = a.evidence_status;
    if (evidence.some((e) => !e.verified)) {
      needsHuman = true;
      own.push('Citation introuvable dans le document source : observation non vérifiable.');
    }
    if (status === 'documented' && !evidence.some((e) => e.verified)) {
      // Une affirmation sans preuve vérifiée n'est jamais présentée comme un fait établi.
      status = 'ambiguous';
      needsHuman = true;
      own.push('Aucune preuve vérifiable : l’élément n’est pas considéré comme documenté.');
    }
    if (status === 'contradictory') needsHuman = true;
    return { criterionKey: c.key, evidenceStatus: status, observation: a.observation, evidence, limitations: [...new Set(own)] };
  });

  const summary = parsed.data.summary.map((s) => {
    const hit = sensitiveContent(s.text);
    if (hit) throw new OutputBlocked('SENSITIVE_INFERENCE', `summary: ${hit}`);
    return { text: s.text, criterionKey: s.criterion_id ?? null, evidence: s.evidence.filter((e) => texts.has(e.document_id)).map(verify) };
  });

  const readable = documents.some((d) => d.pages.some((p) => p.trim().length > 0));
  if (!readable) limitations.push('Aucun document exploitable : la lecture du dossier original est nécessaire.');
  const screening = assessments.filter((a) => a.evidenceStatus !== 'not_applicable');
  let category: AiCategory;
  if (!readable) category = 'incomplete';
  else if (needsHuman) category = 'human_check';
  else if (screening.some((a) => a.evidenceStatus === 'not_found' || a.evidenceStatus === 'ambiguous')) category = 'to_clarify';
  else category = 'documented';
  return { output: { summary, assessments }, category, limitations };
}

// ─── Guides d'entretien ──────────────────────────────────────────────────────

const rawQuestionSchema = z.object({
  criterion_key: z.string().nullable(),
  type: z.enum(QUESTION_TYPES),
  core: z.boolean(),
  question: z.string().min(3).max(500),
  context: z.string().max(500).nullable().optional(),
  source: z.object({ documentId: z.string(), page: z.number().int().positive() }).nullable().optional(),
  indicators: z.array(z.string().min(2).max(200)).max(6).default([]),
});
const guideSchema = z.object({ questions: z.array(rawQuestionSchema).min(1).max(30) });

/** Questions validées, avec un temps indicatif réparti sur la durée (5 min d'accueil et de conclusion). */
export function validateGuide(raw: unknown, durationMinutes: number, criteriaKeys: Set<string>): GuideQuestion[] {
  const forbidden = findForbiddenKey(raw);
  if (forbidden) throw new OutputBlocked('FORBIDDEN_FIELD', forbidden);
  const parsed = guideSchema.safeParse(raw);
  if (!parsed.success) throw new OutputInvalid(parsed.error.issues[0]?.message ?? 'Sortie invalide');
  const questions = parsed.data.questions.filter((q) => q.criterion_key === null || criteriaKeys.has(q.criterion_key));
  for (const q of questions) {
    for (const text of [q.question, q.context ?? '', ...q.indicators]) {
      const hit = sensitiveContent(text);
      if (hit) throw new OutputBlocked('SENSITIVE_INFERENCE', hit);
    }
  }
  const available = durationMinutes - 5;
  const per = Math.floor(available / Math.max(questions.length, 1));
  return questions.map((q, i) => ({
    id: `q${i + 1}`,
    criterionKey: q.criterion_key,
    type: q.type,
    core: q.core,
    question: q.question,
    context: q.context ?? null,
    source: q.source ?? null,
    minutes: Math.max(per, 1),
    indicators: q.indicators,
  }));
}

/** Durée minimale : 3 minutes par question commune, plus l'accueil et la conclusion. */
export function minimumGuideDuration(coreQuestions: number): number {
  return coreQuestions * 3 + 5;
}

// ─── Brouillons de refus ─────────────────────────────────────────────────────

const draftSchema = z.object({ subject: z.string().min(3).max(200), body: z.string().min(20).max(5000) });
const DRAFT_FORBIDDEN = [/\bscore\b/i, /\bnote globale\b/i, /\bclassement\b/i, /\bintelligence artificielle\b/i, /\bl['’]ia\b/i, /\balgorithme\b/i];

export function validateDraft(raw: unknown): { subject: string; body: string } {
  const forbidden = findForbiddenKey(raw);
  if (forbidden) throw new OutputBlocked('FORBIDDEN_FIELD', forbidden);
  const parsed = draftSchema.safeParse(raw);
  if (!parsed.success) throw new OutputInvalid(parsed.error.issues[0]?.message ?? 'Sortie invalide');
  const text = `${parsed.data.subject}\n${parsed.data.body}`;
  const hit = sensitiveContent(text) ?? DRAFT_FORBIDDEN.find((r) => r.test(text))?.source ?? null;
  if (hit) throw new OutputBlocked('SENSITIVE_INFERENCE', hit);
  return parsed.data;
}

// ─── Minimisation ────────────────────────────────────────────────────────────

/**
 * Pseudonymisation avant envoi au modèle (spec §8.3 étape 4) : identité et
 * coordonnées remplacées. Les citations sont vérifiées sur ce même texte.
 */
export function pseudonymize(text: string, person: { firstName: string; lastName: string; email: string | null; phone: string | null }): string {
  let out = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/(?:\+33\s?|0)[1-9](?:[\s.-]?\d{2}){4}/g, '[téléphone]')
    .replace(/https?:\/\/(?:www\.)?linkedin\.com\/\S+/gi, '[profil]');
  for (const part of [`${person.firstName} ${person.lastName}`, person.lastName, person.firstName]) {
    if (part.trim().length < 2) continue;
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Frontières Unicode : `\\b` ignore les lettres accentuées (« Émilie »).
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), '[candidat]');
  }
  return out;
}
