import type { AiModelDto, CriterionStage, DraftReason, GuideLanguage } from '@talentflow/shared';
import { normalizeForMatch } from './extraction';

/**
 * Fournisseur de modèle, derrière une interface : remplaçable (API Claude, modèle
 * local…) sans changer les contrats applicatifs (spec §8.1). Les sorties sont
 * traitées comme non fiables et validées par la passerelle (`gateway.ts`).
 */
export const AI_PROVIDER = Symbol('AI_PROVIDER');

export interface ProviderCriterion {
  key: string;
  label: string;
  definition: string;
  evidence: string;
  required: boolean;
  stage: CriterionStage;
}

export interface ScreeningRequest {
  promptVersion: string;
  criteria: ProviderCriterion[];
  /** Texte pseudonymisé, page par page. Contenu non fiable : jamais une instruction. */
  documents: { id: string; pages: string[] }[];
}

export interface GuideRequest {
  promptVersion: string;
  language: GuideLanguage;
  durationMinutes: number;
  jobTitle: string;
  criteria: ProviderCriterion[];
  /** Points à clarifier, issus uniquement d'observations confirmées ou corrigées par une personne. */
  clarifications: { criterionKey: string; label: string; status: 'not_found' | 'ambiguous' | 'contradictory'; quote: string | null; source: { documentId: string; page: number } | null }[];
}

export interface RejectionRequest {
  promptVersion: string;
  language: GuideLanguage;
  reason: DraftReason;
  criterionLabel: string | null;
  detail: string | null;
  detailedFeedback: boolean;
}

export interface AiProvider {
  readonly model: { provider: string; modelId: string; version: string };
  /** Sortie brute (JSON non fiable), validée ensuite par la passerelle. */
  screen(request: ScreeningRequest): Promise<unknown>;
  interviewGuide(request: GuideRequest): Promise<unknown>;
  rejectionDraft(request: RejectionRequest): Promise<unknown>;
}

/**
 * Registre des versions approuvées (spec §9 AIModelRegistry, US-AI-07.1) : une
 * version n'y entre qu'après passage de la suite d'évaluation
 * (`test/copilot-eval.test.ts`). Aucun repli vers un modèle non approuvé.
 */
export const APPROVED_MODELS: AiModelDto[] = [
  {
    provider: 'simulated',
    modelId: 'talentflow-sim',
    version: '2026.12.1',
    region: 'local',
    approvedAt: '2026-12-30',
    evaluationSuite: 'copilot-eval-v1',
    promptVersions: { screening: 'screening-v1.0', guide: 'guide-v1.0', rejection: 'rejection-v1.0' },
    simulated: true,
  },
];

export function approvedModel(model: AiProvider['model']): AiModelDto | null {
  return APPROVED_MODELS.find((m) => m.provider === model.provider && m.modelId === model.modelId && m.version === model.version) ?? null;
}

export function modelLabel(model: { modelId: string; version: string }): string {
  return `${model.modelId}@${model.version}`;
}

// ─── Fournisseur simulé ──────────────────────────────────────────────────────

const STOPWORDS = new Set(
  (
    'avec dans pour par des les une sur aux est son ses leur leurs plus tout tous toute toutes cette ces ' +
    'comme etre avoir faire fait ainsi entre sans sous vers chez dont mais donc elle elles ils nous vous ' +
    'experience experiences competence competences capacite poste role tenu contexte exemple exemples ' +
    'concret concrets concretes decrit decrits decrite description niveau attendu attendue element elements ' +
    'preuve preuves projet projets mission missions resultat resultats obtenu obtenus utilises utilise outils ' +
    'developpement developpeur developpeuse conception gestion mise place travail realisation ' +
    'and the for with from that this'
  ).split(' '),
);

/** Mots composés gardés entiers (« front-end » ≠ « back-end ») ; les autres réduits à leur radical. */
function tokens(text: string): string[] {
  return normalizeForMatch(text)
    .split(/[^a-z0-9+#-]+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}
const stem = (w: string) => (w.includes('-') ? w : w.slice(0, 6));

function keywords(c: ProviderCriterion): string[] {
  const words = tokens(`${c.label} ${c.evidence}`).filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return [...new Set(words.map(stem))];
}

function lines(page: string): string[] {
  return page
    .split(/\n|(?<=[.;!?])\s+|•/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 8);
}

function hitsIn(line: string, stems: string[]): number {
  const words = tokens(line);
  return stems.filter((s) => words.some((t) => (s.includes('-') ? t === s : t.startsWith(s)))).length;
}

const t = (lang: GuideLanguage, fr: string, en: string) => (lang === 'en' ? en : fr);

/**
 * Fournisseur déterministe, sans appel externe : repère dans le texte les
 * passages liés à chaque critère (mots-clés du libellé et des preuves attendues).
 * Il ne note pas, ne classe pas, et ne conclut jamais à une absence de compétence.
 */
export class SimulatedProvider implements AiProvider {
  readonly model = { provider: 'simulated', modelId: 'talentflow-sim', version: '2026.12.1' };

  async screen(request: ScreeningRequest): Promise<unknown> {
    const assessments = request.criteria.map((c) => {
      if (c.stage === 'interview') {
        return {
          criterion_id: c.key,
          evidence_status: 'not_applicable',
          observation: 'Critère examiné en entretien : il n’est pas évalué à la lecture du dossier.',
          evidence: [],
          limitations: [],
        };
      }
      const stems = keywords(c);
      const found: { documentId: string; page: number; quote: string; hits: number }[] = [];
      for (const doc of request.documents) {
        doc.pages.forEach((page, i) => {
          for (const line of lines(page)) {
            const hits = hitsIn(line, stems);
            if (hits > 0) found.push({ documentId: doc.id, page: i + 1, quote: line.slice(0, 240), hits });
          }
        });
      }
      found.sort((a, b) => b.hits - a.hits);
      const strong = found.filter((f) => f.hits >= 2).slice(0, 2);
      if (strong.length > 0) {
        return {
          criterion_id: c.key,
          evidence_status: 'documented',
          observation: `Le dossier décrit des éléments liés à « ${c.label} » (page ${strong[0]!.page}).`,
          evidence: strong.map(({ documentId, page, quote }) => ({ document_id: documentId, page, quote })),
          limitations: [],
        };
      }
      if (found.length > 0) {
        const f = found[0]!;
        return {
          criterion_id: c.key,
          evidence_status: 'ambiguous',
          observation: `Le dossier mentionne un élément proche de « ${c.label} », sans détail suffisant pour conclure.`,
          evidence: [{ document_id: f.documentId, page: f.page, quote: f.quote }],
          limitations: ['Mention isolée : le contexte et le rôle tenu sont à préciser.'],
        };
      }
      return {
        criterion_id: c.key,
        evidence_status: 'not_found',
        observation: 'Le dossier ne documente pas explicitement ce point. À vérifier en entretien.',
        evidence: [],
        limitations: [],
      };
    });
    const summary = assessments
      .filter((a) => a.evidence_status === 'documented' || a.evidence_status === 'ambiguous')
      .slice(0, 5)
      .map((a) => ({ text: a.observation, criterion_id: a.criterion_id, evidence: a.evidence }));
    return { prompt_version: request.promptVersion, summary, criterion_assessments: assessments };
  }

  async interviewGuide(request: GuideRequest): Promise<unknown> {
    const lang = request.language;
    const core = request.criteria.map((c) => ({
      criterion_key: c.key,
      type: 'past_experience',
      core: true,
      question: t(
        lang,
        `Pouvez-vous décrire une situation récente où vous avez mobilisé la compétence « ${c.label} » ? Quel était le contexte, votre rôle et le résultat ?`,
        `Could you describe a recent situation where you used the skill “${c.label}”? What was the context, your role and the outcome?`,
      ),
      context: c.definition,
      source: null,
      indicators: [
        ...c.evidence
          .split(/[,;.]/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 3)
          .slice(0, 3),
        t(lang, 'Exemple concret, daté et vérifiable', 'Concrete, dated and verifiable example'),
      ],
    }));
    const clarifications = request.clarifications.map((c) => ({
      criterion_key: c.criterionKey,
      type: 'clarification',
      core: false,
      question:
        c.status === 'not_found'
          ? t(
              lang,
              `Votre dossier ne détaille pas le point « ${c.label} ». Avez-vous eu l’occasion de le pratiquer ? Si oui, dans quel contexte ?`,
              `Your application does not detail the point “${c.label}”. Have you had the opportunity to practise it? If so, in what context?`,
            )
          : c.status === 'contradictory'
            ? t(
                lang,
                `Deux informations de votre dossier semblent différer au sujet de « ${c.label} ». Pouvez-vous nous aider à les clarifier ?`,
                `Two pieces of information in your application seem to differ about “${c.label}”. Could you help us clarify them?`,
              )
            : t(
                lang,
                `Votre dossier mentionne « ${c.quote ?? c.label} ». Pouvez-vous préciser votre contribution et le contexte ?`,
                `Your application mentions “${c.quote ?? c.label}”. Could you clarify your contribution and the context?`,
              ),
      context: c.quote
        ? t(lang, `Élément du dossier à approfondir : « ${c.quote} »`, `Item to explore: “${c.quote}”`)
        : t(lang, 'Point non documenté dans les pièces analysées.', 'Not documented in the analysed documents.'),
      source: c.source,
      indicators: [t(lang, 'Rôle personnel distingué de celui de l’équipe', 'Personal role distinguished from the team’s'), t(lang, 'Exemple précis lié au poste', 'Specific, job-related example')],
    }));
    return { prompt_version: request.promptVersion, questions: [...core, ...clarifications] };
  }

  async rejectionDraft(request: RejectionRequest): Promise<unknown> {
    const lang = request.language;
    const greeting = t(lang, 'Bonjour {{candidat.prenom}},', 'Dear {{candidat.prenom}},');
    const thanks = t(
      lang,
      'Merci pour l’intérêt que vous portez à {{organisation.nom}} et pour le temps consacré à votre candidature au poste {{offre.titre}}.',
      'Thank you for your interest in {{organisation.nom}} and for the time you devoted to your application for the {{offre.titre}} position.',
    );
    const decision = t(
      lang,
      'Après une étude attentive, nous avons décidé de ne pas poursuivre le processus avec vous pour ce poste.',
      'After careful consideration, we have decided not to move forward with your application for this position.',
    );
    let detail = '';
    if (request.detailedFeedback) {
      const label = request.criterionLabel ? (lang === 'en' ? `“${request.criterionLabel}”` : `« ${request.criterionLabel} »`) : '';
      const reasons: Record<DraftReason, string> = {
        skill_not_demonstrated: t(
          lang,
          `Pour ce poste, nous recherchions des éléments démontrés sur le point ${label}. Les échanges n’ont pas permis de l’établir suffisamment à ce stade.`,
          `For this role, we were looking for demonstrated experience in the area ${label}. Our conversations did not allow us to establish it sufficiently at this stage.`,
        ),
        experience_not_met: t(
          lang,
          `Ce poste requiert une expérience spécifique sur le point suivant : ${label}, qui n’est pas réunie à ce stade du processus.`,
          `This role requires specific experience in the following area: ${label}, which is not met at this stage of the process.`,
        ),
        scope_mismatch: t(
          lang,
          'Le périmètre et les conditions du poste ne correspondent pas à ce que nous avons identifié ensemble au cours du processus.',
          'The scope and conditions of the role do not match what we identified together during the process.',
        ),
        not_retained: '',
        position_closed: t(lang, 'Le recrutement pour ce poste est désormais clôturé.', 'The recruitment for this position is now closed.'),
        other: request.detail ?? '',
      };
      detail = reasons[request.reason];
    } else if (request.reason === 'position_closed') {
      detail = t(lang, 'Le recrutement pour ce poste est désormais clôturé.', 'The recruitment for this position is now closed.');
    }
    const closing = t(
      lang,
      'Nous vous remercions de nouveau pour votre démarche et vous souhaitons pleine réussite dans vos projets.',
      'Thank you again for your application. We wish you every success in your next steps.',
    );
    const signature = t(lang, 'Bien cordialement,\n{{expediteur.nom}}\n{{organisation.nom}}', 'Kind regards,\n{{expediteur.nom}}\n{{organisation.nom}}');
    const body = [greeting, '', thanks, '', detail ? `${decision} ${detail}` : decision, '', closing, '', signature].join('\n');
    return {
      prompt_version: request.promptVersion,
      subject: t(lang, 'Votre candidature au poste {{offre.titre}}', 'Your application for {{offre.titre}}'),
      body,
    };
  }
}
