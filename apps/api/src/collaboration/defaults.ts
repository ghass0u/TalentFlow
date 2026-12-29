import { desc, eq, sql } from 'drizzle-orm';
import type { ScorecardCriterion } from '@talentflow/shared';
import { newId } from '../common/ids';
import type { DbExecutor } from '../db/db.service';
import { emailTemplates, scorecardTemplates } from '../db/schema';

/**
 * Grille par défaut : critères observables, liés au poste, chacun avec une
 * définition (PRD §3.3 F). Modifiable par offre.
 */
export const DEFAULT_CRITERIA: ScorecardCriterion[] = [
  {
    key: 'competences_metier',
    label: 'Compétences métier',
    definition: 'Maîtrise des savoir-faire indispensables décrits dans l’offre, illustrée par des exemples concrets.',
    required: true,
    evidence: 'Projets ou missions décrits, outils utilisés, rôle tenu et résultat obtenu.',
    stage: 'both',
  },
  {
    key: 'experience_pertinente',
    label: 'Expérience pertinente',
    definition: 'Expériences comparables aux missions du poste : contexte, responsabilités, résultats obtenus.',
    required: true,
    evidence: 'Postes ou projets comparables, durée, périmètre et responsabilités.',
    stage: 'both',
  },
  {
    key: 'communication',
    label: 'Communication liée au poste',
    definition: 'Capacité à expliquer clairement une démarche ou un résultat, au niveau attendu pour le poste.',
    required: false,
    evidence: 'Explication structurée d’un projet ou d’une décision pendant l’entretien.',
    stage: 'interview',
  },
];

export const DEFAULT_EMAIL_TEMPLATES = [
  {
    name: 'Invitation à un entretien',
    subject: 'Entretien pour le poste {{offre.titre}}',
    body: [
      'Bonjour {{candidat.prenom}},',
      '',
      'Merci pour votre candidature au poste {{offre.titre}}. Nous vous proposons un entretien ({{entretien.type}}) le {{entretien.date}}.',
      '',
      'Lieu : {{entretien.lieu}}',
      '',
      'Pouvez-vous nous confirmer votre disponibilité en répondant à ce message ?',
      '',
      'Bien cordialement,',
      '{{expediteur.nom}}',
      '{{organisation.nom}}',
    ].join('\n'),
  },
  {
    name: 'Demande d’informations complémentaires',
    subject: 'Votre candidature au poste {{offre.titre}}',
    body: [
      'Bonjour {{candidat.prenom}},',
      '',
      'Merci pour votre candidature au poste {{offre.titre}}. Afin de poursuivre l’étude de votre dossier, pourriez-vous nous préciser vos disponibilités pour un premier échange ?',
      '',
      'Bien cordialement,',
      '{{expediteur.nom}}',
      '{{organisation.nom}}',
    ].join('\n'),
  },
  {
    name: 'Réponse après étude du dossier',
    subject: 'Votre candidature au poste {{offre.titre}}',
    body: [
      'Bonjour {{candidat.prenom}},',
      '',
      'Merci de l’intérêt que vous portez à {{organisation.nom}} et du temps consacré à votre candidature au poste {{offre.titre}}.',
      '',
      'Après étude attentive, nous ne donnerons pas suite à votre candidature pour ce poste. Cette décision ne remet pas en cause la qualité de votre parcours.',
      '',
      'Nous vous souhaitons pleine réussite dans vos recherches.',
      '',
      'Bien cordialement,',
      '{{expediteur.nom}}',
      '{{organisation.nom}}',
    ].join('\n'),
  },
  {
    name: 'Réponse après entretien',
    subject: 'Suite à notre entretien — {{offre.titre}}',
    body: [
      'Bonjour {{candidat.prenom}},',
      '',
      'Merci pour le temps que vous nous avez accordé lors de nos échanges pour le poste {{offre.titre}}.',
      '',
      'Nous avons choisi de poursuivre avec un autre profil, plus proche des besoins actuels de l’équipe. Nous vous remercions sincèrement pour la qualité de nos échanges.',
      '',
      'Bien cordialement,',
      '{{expediteur.nom}}',
      '{{organisation.nom}}',
    ].join('\n'),
  },
];

export async function createDefaultEmailTemplates(db: DbExecutor, tenantId: string, createdBy: string | null = null) {
  await db.insert(emailTemplates).values(DEFAULT_EMAIL_TEMPLATES.map((t) => ({ id: newId(), tenantId, createdBy, ...t })));
}

/** Modèles initiaux pour les espaces créés avant le Lot 2 (aucun modèle jamais créé). */
export async function ensureEmailTemplates(db: DbExecutor, tenantId: string) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(emailTemplates).where(eq(emailTemplates.tenantId, tenantId));
  if ((row?.n ?? 0) === 0) await createDefaultEmailTemplates(db, tenantId);
}

export async function createDefaultScorecard(db: DbExecutor, tenantId: string, jobId: string, createdBy: string | null = null) {
  const id = newId();
  await db.insert(scorecardTemplates).values({ id, tenantId, jobId, version: 1, criteria: DEFAULT_CRITERIA, createdBy });
  return id;
}

/** Dernière version de la grille de l'offre ; créée avec les critères par défaut si absente. */
export async function currentScorecardTemplate(db: DbExecutor, tenantId: string, jobId: string) {
  const [latest] = await db
    .select()
    .from(scorecardTemplates)
    .where(eq(scorecardTemplates.jobId, jobId))
    .orderBy(desc(scorecardTemplates.version))
    .limit(1);
  if (latest) return latest;
  await db
    .insert(scorecardTemplates)
    .values({ id: newId(), tenantId, jobId, version: 1, criteria: DEFAULT_CRITERIA })
    .onConflictDoNothing();
  const [created] = await db
    .select()
    .from(scorecardTemplates)
    .where(eq(scorecardTemplates.jobId, jobId))
    .orderBy(desc(scorecardTemplates.version))
    .limit(1);
  return created!;
}
