import type { StageCategory } from '@talentflow/shared';
import { newId } from '../common/ids';
import type { DbExecutor } from '../db/db.service';
import { jobStages, sources } from '../db/schema';

export const DEFAULT_SOURCES = [
  { key: 'careers_page', name: 'Page carrière', category: 'inbound' },
  { key: 'manual', name: 'Ajout manuel', category: 'manual' },
  { key: 'referral', name: 'Cooptation', category: 'referral' },
  { key: 'linkedin', name: 'LinkedIn (saisie manuelle)', category: 'sourcing' },
  { key: 'linkedin_post', name: 'LinkedIn (lien de diffusion)', category: 'inbound' },
  { key: 'job_board', name: 'Job board', category: 'inbound' },
  { key: 'event', name: 'Événement / école', category: 'sourcing' },
  { key: 'unknown', name: 'Inconnue', category: 'unknown' },
] as const;

/** Modèle de pipeline par défaut (PRD §5.7 : 1 à 2 modèles par défaut). */
export const DEFAULT_STAGES: { key: string; label: string; category: StageCategory }[] = [
  { key: 'new', label: 'Nouvelles candidatures', category: 'new' },
  { key: 'screening', label: 'Présélection', category: 'screening' },
  { key: 'interview_hr', label: 'Entretien RH', category: 'interview' },
  { key: 'interview_manager', label: 'Entretien manager', category: 'interview' },
  { key: 'offer', label: 'Offre', category: 'offer' },
  { key: 'hired', label: 'Embauché·e', category: 'hired' },
  { key: 'rejected', label: 'Refusée', category: 'rejected' },
  { key: 'withdrawn', label: 'Retirée', category: 'withdrawn' },
];

export async function createDefaultSources(db: DbExecutor, tenantId: string): Promise<void> {
  await db
    .insert(sources)
    .values(DEFAULT_SOURCES.map((s) => ({ id: newId(), tenantId, ...s })))
    .onConflictDoNothing();
}

export async function createDefaultStages(db: DbExecutor, tenantId: string, jobId: string) {
  return db
    .insert(jobStages)
    .values(DEFAULT_STAGES.map((s, position) => ({ id: newId(), tenantId, jobId, position, ...s })))
    .returning();
}

/** Avis d'information par défaut (US-11.1) ; personnalisable par tenant au Lot 3. */
export const DEFAULT_PRIVACY_NOTICE_VERSION = 'default-2026-12';
export function defaultPrivacyNotice(organizationName: string): string {
  return [
    `${organizationName} traite les informations de votre candidature pour gérer ce recrutement (étude du dossier, échanges, entretiens).`,
    'Seules les personnes impliquées dans le recrutement y ont accès. Vos données sont conservées pendant la procédure, puis archivées ou supprimées selon la politique de conservation de l’entreprise.',
    'Vous pouvez demander l’accès, la rectification ou l’effacement de vos données, ou vous opposer à leur traitement, en contactant l’entreprise.',
    'Aucune décision n’est prise de façon automatisée.',
  ].join('\n\n');
}
