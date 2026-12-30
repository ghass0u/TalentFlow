/**
 * Données de démonstration : un espace complet pour tester sans s'inscrire.
 *
 *   pnpm db:seed     (base vide ou sans espace « demo »)
 *   pnpm db:fresh    (réinitialise la base puis lance le seed)
 *
 * Utilise la connexion propriétaire. Les identifiants sont repris par les
 * boutons de connexion rapide de la page /login en développement.
 */
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Pool } from 'pg';
import {
  aiNoticeSection,
  PROVIDER_INFO,
  normalizeCriterion,
  utcToZonedParts,
  zonedTimeToUtc,
  type InterviewKind,
  type Recommendation,
  type ScoreLevel,
  type ScorecardCriterion,
  type StageCategory,
} from '@talentflow/shared';
import { extractPages } from '../copilot/extraction';
import { pseudonymize, validateDraft, validateGuide, validateScreening } from '../copilot/gateway';
import { APPROVED_MODELS, modelLabel, SimulatedProvider } from '../copilot/provider';
import { makeTextPdf } from '../copilot/text-pdf';
import { createDefaultEmailTemplates, createDefaultScorecard } from '../collaboration/defaults';
import { hashPassword } from '../common/crypto';
import { newId } from '../common/ids';
import { loadLocalEnv } from '../config/local-env';
import * as schema from '../db/schema';
import type { DbService } from '../db/db.service';
import type { AppConfig } from '../config/config';
import { SimulatedWorld } from '../integrations/providers';
import { TokenCipher } from '../integrations/token-cipher';
import { FileStorage } from '../files/storage.service';
import { buildOfferPdf } from '../offers/offers.service';
import { DEFAULT_PRIVACY_NOTICE_VERSION, DEFAULT_SOURCES, DEFAULT_STAGES } from '../recruiting/defaults';

const {
  tenants,
  users,
  memberships,
  sources,
  jobs,
  jobStages,
  candidates,
  applications,
  applicationStageHistory,
  candidateDocuments,
  candidatePrivacyRecords,
  tags,
  candidateTags,
  auditEvents,
  jobTeamMembers,
  interviews,
  interviewParticipants,
  interviewEvents,
  scorecardSubmissions,
  scorecardEvents,
  comments,
  communications,
  emailTemplates,
  privacyNotices,
  privacySettings,
  reminderSettings,
  scorecardReminders,
  automationRules,
  automationRuns,
  notifications,
  retentionTasks,
  privacyRequests,
  privacyRequestEvents,
  aiSettings,
  documentTexts,
  aiAnalysisRuns,
  aiReviews,
  interviewGuides,
  interviewGuideVersions,
  rejectionDrafts,
  scorecardTemplates,
  integrationConnections,
  calendarSyncs,
  slackDeliveries,
  offers,
  offerVersions,
  offerEvents,
} = schema;

export const DEMO_PASSWORD = 'demo-talentflow';
export const DEMO_SLUG = 'demo';

const ACCOUNTS = [
  { key: 'admin', email: 'admin@demo.test', name: 'Sophie Bernard', role: 'admin' },
  { key: 'recruiter', email: 'recruteur@demo.test', name: 'Karim Haddad', role: 'recruiter' },
  { key: 'hm', email: 'manager@demo.test', name: 'Julie Moreau', role: 'hiring_manager' },
  { key: 'interviewer', email: 'interviewer@demo.test', name: 'Thomas Petit', role: 'interviewer' },
] as const;

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

type JobSeed = {
  key: string;
  title: string;
  department: string;
  location: string;
  workplaceType: 'onsite' | 'hybrid' | 'remote';
  employmentType: 'cdi' | 'cdd' | 'internship' | 'apprenticeship';
  status: 'draft' | 'open' | 'paused' | 'closed';
  hm?: 'hm';
  salary?: [number, number];
  openedDaysAgo: number;
  description: string | null;
};

const JOBS: JobSeed[] = [
  {
    key: 'fullstack',
    title: 'Développeur·se Full-stack',
    department: 'Produit & Tech',
    location: 'Lyon',
    workplaceType: 'hybrid',
    employmentType: 'cdi',
    status: 'open',
    hm: 'hm',
    salary: [48000, 58000],
    openedDaysAgo: 34,
    description: [
      'Lumen Studio conçoit des outils de planification pour les ateliers de fabrication.',
      '',
      'Vos missions',
      '• Concevoir et livrer des fonctionnalités de bout en bout (TypeScript, React, Node.js, PostgreSQL)',
      '• Participer aux revues de code et à l’amélioration continue de la plateforme',
      '• Travailler en binôme avec l’équipe design et les clients pilotes',
      '',
      'Profil recherché',
      '• 3 ans d’expérience ou plus en développement web',
      '• Goût pour la qualité, les tests et la simplicité',
      '',
      'Télétravail 2 jours par semaine, mutuelle prise en charge à 100 %.',
    ].join('\n'),
  },
  {
    key: 'designer',
    title: 'Product Designer',
    department: 'Produit & Tech',
    location: 'Lyon',
    workplaceType: 'remote',
    employmentType: 'cdi',
    status: 'open',
    salary: [42000, 50000],
    openedDaysAgo: 18,
    description: [
      'Vous rejoignez une équipe produit de 8 personnes pour imaginer l’expérience de nos utilisateurs en atelier.',
      '',
      '• Recherche utilisateur sur le terrain',
      '• Prototypage et tests',
      '• Contribution au design system',
    ].join('\n'),
  },
  {
    key: 'communication',
    title: 'Chargé·e de communication',
    department: 'Marketing',
    location: 'Lyon',
    workplaceType: 'onsite',
    employmentType: 'cdd',
    status: 'paused',
    openedDaysAgo: 50,
    description: 'CDD de 12 mois pour accompagner le lancement de notre nouvelle offre. Recrutement suspendu le temps de revoir le budget.',
  },
  {
    key: 'daf',
    title: 'Responsable administratif·ve et financier·e',
    department: 'Finance',
    location: 'Lyon',
    workplaceType: 'onsite',
    employmentType: 'cdi',
    status: 'draft',
    openedDaysAgo: 2,
    description: null,
  },
  {
    key: 'data',
    title: 'Stage Data Analyst',
    department: 'Produit & Tech',
    location: 'Lyon',
    workplaceType: 'hybrid',
    employmentType: 'internship',
    status: 'closed',
    openedDaysAgo: 90,
    description: 'Stage de 6 mois au sein de l’équipe produit.',
  },
];

type Path = { stage: string; reason?: string }[];
type CandidateSeed = {
  first: string;
  last: string;
  headline: string;
  city: string;
  tags?: string[];
  job: string;
  source: string;
  /** Étapes parcourues après « new ». */
  path?: Path;
  appliedDaysAgo: number;
  cv?: boolean;
  email?: boolean;
};

const C = (
  first: string,
  last: string,
  headline: string,
  city: string,
  job: string,
  source: string,
  appliedDaysAgo: number,
  path: Path = [],
  extra: Partial<CandidateSeed> = {},
): CandidateSeed => ({ first, last, headline, city, job, source, appliedDaysAgo, path, cv: true, email: true, ...extra });

const CANDIDATES: CandidateSeed[] = [
  // Développeur·se Full-stack — pipeline bien rempli
  C('Léa', 'Fontaine', 'Développeuse full-stack chez Maison Cadre', 'Lyon', 'fullstack', 'linkedin_post', 2),
  C('Hugo', 'Lambert', 'Développeur React', 'Villeurbanne', 'fullstack', 'linkedin_post', 3),
  C('Amina', 'Diallo', 'Ingénieure logiciel', 'Grenoble', 'fullstack', 'job_board', 4, [], { tags: ['Anglais courant'] }),
  C('Maxime', 'Girard', 'Développeur Node.js', 'Lyon', 'fullstack', 'linkedin', 9, [{ stage: 'screening' }], { tags: ['Senior'] }),
  C('Chloé', 'Roux', 'Développeuse back-end Python', 'Saint-Étienne', 'fullstack', 'careers_page', 11, [{ stage: 'screening' }]),
  C('Nicolas', 'Faure', 'Lead développeur', 'Lyon', 'fullstack', 'referral', 15, [{ stage: 'screening' }, { stage: 'interview_hr' }], {
    tags: ['Senior', 'Cooptation'],
  }),
  C('Sarah', 'Benali', 'Développeuse TypeScript', 'Annecy', 'fullstack', 'careers_page', 16, [{ stage: 'screening' }, { stage: 'interview_hr' }], {
    tags: ['Remote OK'],
  }),
  C('Julien', 'Mercier', 'Ingénieur full-stack', 'Lyon', 'fullstack', 'job_board', 20, [
    { stage: 'screening' },
    { stage: 'interview_hr' },
    { stage: 'interview_manager' },
  ]),
  C('Émilie', 'Chevalier', 'Développeuse senior', 'Lyon', 'fullstack', 'referral', 24, [
    { stage: 'screening' },
    { stage: 'interview_hr' },
    { stage: 'interview_manager' },
    { stage: 'offer' },
  ], { tags: ['Senior'] }),
  C('Antoine', 'Blanc', 'Développeur PHP', 'Mâcon', 'fullstack', 'careers_page', 12, [{ stage: 'rejected', reason: 'requirements_not_met' }]),
  C('Manon', 'Gauthier', 'Développeuse junior', 'Lyon', 'fullstack', 'event', 19, [
    { stage: 'screening' },
    { stage: 'rejected', reason: 'experience_level' },
  ], { tags: ['Vivier 2027'] }),
  C('Yanis', 'Perrin', 'Développeur full-stack', 'Bourg-en-Bresse', 'fullstack', 'linkedin', 22, [
    { stage: 'screening' },
    { stage: 'interview_hr' },
    { stage: 'withdrawn', reason: 'accepted_other_offer' },
  ]),
  C('Inès', 'Robin', 'Ingénieure DevOps', 'Lyon', 'fullstack', 'careers_page', 1, [], { cv: true }),

  // Product Designer
  C('Clara', 'Morel', 'UX designer', 'Paris', 'designer', 'careers_page', 3, [], { tags: ['Remote OK'] }),
  C('Lucas', 'Simon', 'Product designer', 'Bordeaux', 'designer', 'linkedin', 6, [{ stage: 'screening' }], { tags: ['Remote OK'] }),
  C('Zoé', 'Laurent', 'UI designer freelance', 'Nantes', 'designer', 'job_board', 10, [{ stage: 'screening' }, { stage: 'interview_hr' }]),
  C('Rayan', 'Michel', 'Designer d’interaction', 'Lille', 'designer', 'careers_page', 8, [{ stage: 'rejected', reason: 'conditions_mismatch' }]),
  C('Élodie', 'Garnier', 'Product designer senior', 'Lyon', 'designer', 'referral', 13, [
    { stage: 'screening' },
    { stage: 'interview_hr' },
    { stage: 'interview_manager' },
    { stage: 'offer' },
  ], { tags: ['Senior', 'Cooptation'] }),

  // Chargé·e de communication (suspendue)
  C('Camille', 'Dupuis', 'Chargée de communication', 'Lyon', 'communication', 'careers_page', 40, [{ stage: 'screening' }]),
  C('Mathis', 'Bonnet', 'Community manager', 'Lyon', 'communication', 'job_board', 38),
  C('Louise', 'Fabre', 'Responsable communication', 'Vienne', 'communication', 'careers_page', 44, [{ stage: 'screening' }, { stage: 'interview_hr' }]),

  // Stage Data Analyst (clôturée, une embauche)
  C('Adam', 'Leroy', 'Étudiant en école d’ingénieurs', 'Lyon', 'data', 'event', 85, [
    { stage: 'screening' },
    { stage: 'interview_hr' },
    { stage: 'interview_manager' },
    { stage: 'offer' },
    { stage: 'hired' },
  ]),
  C('Jade', 'Marchand', 'Étudiante en master statistiques', 'Lyon', 'data', 'careers_page', 80, [
    { stage: 'screening' },
    { stage: 'interview_hr' },
    { stage: 'rejected', reason: 'position_filled' },
  ], { tags: ['Vivier 2027'] }),
  C('Paul', 'Muller', 'Étudiant en économie', 'Grenoble', 'data', 'careers_page', 78, [{ stage: 'rejected', reason: 'position_filled' }]),
];

/**
 * Grille de l'offre Full-stack, utilisée par les évaluations et par le Copilot
 * (source unique). Les clés des trois premiers critères restent celles des
 * évaluations déjà saisies.
 */
const FULLSTACK_CRITERIA: ScorecardCriterion[] = [
  {
    key: 'competences_metier',
    label: 'Développement TypeScript et React',
    definition: 'Conception d’interfaces web maintenables en TypeScript avec React.',
    required: true,
    evidence: 'Projets front-end en React ou TypeScript, rôle tenu, contexte',
    stage: 'both',
  },
  {
    key: 'experience_pertinente',
    label: 'API et bases de données',
    definition: 'Conception d’API REST et modélisation de données PostgreSQL en production.',
    required: true,
    evidence: 'API REST, PostgreSQL, modélisation, migrations',
    stage: 'both',
  },
  {
    key: 'tests_automatises',
    label: 'Tests automatisés',
    definition: 'Mise en place de tests unitaires et end-to-end, intégration continue.',
    required: false,
    evidence: 'Tests unitaires, tests end-to-end, intégration continue',
    stage: 'both',
  },
  {
    key: 'communication',
    label: 'Collaboration avec le produit',
    definition: 'Travail avec designers et product managers : ateliers, arbitrages, refinement.',
    required: false,
    evidence: 'Ateliers, refinement, arbitrages',
    stage: 'interview',
  },
];

/** CV de démonstration (fictifs) : texte réellement extractible, sur une ou deux pages. */
const CV_PAGES: Record<string, string[][]> = {
  'Émilie Chevalier': [
    [
      'Émilie Chevalier — Développeuse senior',
      'Expérience',
      'Nordcloud SaaS (2021-2025) : développement front-end en React et TypeScript',
      'd’un back-office multi-tenant utilisé par 400 entreprises clientes.',
      'Conception d’API REST en Node.js et PostgreSQL, modélisation des données',
      'et migrations de schéma en production.',
    ],
    [
      'Qualité',
      'Mise en place de tests unitaires (Vitest) et de tests end-to-end (Playwright),',
      'intégrés à l’intégration continue GitLab.',
      'Formation : Master informatique, Université Lyon 1.',
    ],
  ],
  'Julien Mercier': [
    [
      'Julien Mercier — Ingénieur full-stack',
      'Agence Pixel (2020-2025) : réalisation de sites et d’applications pour des PME.',
      'Interfaces en React pour deux projets clients.',
      'Développement d’API REST avec Node.js et PostgreSQL, modélisation des données clients.',
      'Gestion de projet en autonomie, relation client.',
    ],
  ],
  'Nicolas Faure': [
    [
      'Nicolas Faure — Lead développeur',
      'Fintech Rhône (2019-2025) : encadrement d’une équipe de 5 développeurs.',
      'Développement front-end React et TypeScript sur l’espace client.',
      'Architecture des API REST et des bases PostgreSQL, migrations sans interruption.',
    ],
    ['Pratiques', 'Revue de code, tests ponctuels sur les modules critiques.', 'Animation des rituels agiles de l’équipe.'],
  ],
  'Sarah Benali': [
    [
      'Sarah Benali — Développeuse TypeScript',
      'Studio Alpin (2022-2025) : développement front-end en TypeScript et React',
      'd’une application de réservation, design system interne.',
      'Consommation d’API GraphQL, tests unitaires avec Jest et intégration continue.',
    ],
  ],
  'Chloé Roux': [
    [
      'Chloé Roux — Développeuse back-end Python',
      'DataSoft (2021-2025) : services Python et Django, API REST et bases PostgreSQL.',
      'Modélisation des données, migrations et optimisation des requêtes.',
      'Tests unitaires avec pytest et intégration continue GitHub Actions.',
    ],
  ],
  'Léa Fontaine': [
    [
      'Léa Fontaine — Développeuse full-stack',
      'Maison Cadre (2022-2025) : développement d’un e-commerce en React et TypeScript.',
      'API REST Node.js, base PostgreSQL et modélisation du catalogue.',
      'Tests end-to-end avec Cypress.',
    ],
  ],
  'Hugo Lambert': [['Hugo Lambert — Développeur React', 'Freelance (2023-2025) : intégration d’interfaces React pour des startups.', 'Animation d’ateliers avec les designers.']],
};

function cvPdf(c: { first: string; last: string; headline: string; city: string }): Buffer {
  const name = `${c.first} ${c.last}`;
  // Maxime : CV scanné (image), sans texte exploitable.
  if (name === 'Maxime Girard') return makeTextPdf([[]]);
  return makeTextPdf(CV_PAGES[name] ?? [[name, c.headline, `${c.city}, France`, '', 'CV de démonstration généré par TalentFlow.', 'Expérience, formation et compétences fictives.']]);
}

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '');

async function main() {
  loadLocalEnv();
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL manquant');
  const storageRoot = (() => {
    const dir = process.env.STORAGE_DIR ?? 'storage';
    return isAbsolute(dir) ? dir : resolve(process.cwd(), dir);
  })();

  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema });

  try {
    const [existing] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, DEMO_SLUG));
    if (existing) {
      console.log('L’espace de démo existe déjà. Pour repartir de zéro : pnpm db:fresh');
      return;
    }

    const passwordHash = await hashPassword(DEMO_PASSWORD);
    // Fournisseurs simulés (Lot 4) : même clé de chiffrement que l'API.
    const files = new FileStorage({ STORAGE_DIR: storageRoot } as unknown as AppConfig);
    const world = new SimulatedWorld({ system: db } as unknown as DbService);
    const cipher = new TokenCipher({ INTEGRATIONS_KEY: process.env.INTEGRATIONS_KEY, INTEGRATIONS_KEY_PREVIOUS: process.env.INTEGRATIONS_KEY_PREVIOUS, NODE_ENV: 'test' } as unknown as AppConfig);

    await db.transaction(async (tx) => {
      const tenantId = newId();
      await tx.insert(tenants).values({ id: tenantId, name: 'Lumen Studio', slug: DEMO_SLUG, createdAt: daysAgo(120) });
      const audit = (action: string, resourceType: string, resourceId: string, actorId: string | null, at: Date, metadata = {}) =>
        tx.insert(auditEvents).values({ id: newId(), tenantId, actorId, action, resourceType, resourceId, metadata, createdAt: at });

      // Comptes
      const userIds: Record<string, string> = {};
      for (const a of ACCOUNTS) {
        const id = newId();
        userIds[a.key] = id;
        const [found] = await tx.select({ id: users.id }).from(users).where(eq(users.email, a.email));
        if (found) {
          userIds[a.key] = found.id;
        } else {
          await tx.insert(users).values({ id, email: a.email, name: a.name, passwordHash, emailVerifiedAt: daysAgo(120) });
        }
        await tx.insert(memberships).values({
          id: newId(),
          tenantId,
          userId: userIds[a.key]!,
          role: a.role,
          status: 'active',
          joinedAt: daysAgo(a.key === 'admin' ? 120 : 100),
          invitedBy: a.key === 'admin' ? null : userIds.admin!,
        });
      }
      const admin = userIds.admin!;
      const recruiter = userIds.recruiter!;
      await audit('tenant.created', 'tenant', tenantId, admin, daysAgo(120), { slug: DEMO_SLUG });

      // Sources
      const sourceIds: Record<string, string> = {};
      for (const s of DEFAULT_SOURCES) {
        sourceIds[s.key] = newId();
        await tx.insert(sources).values({ id: sourceIds[s.key]!, tenantId, ...s });
      }

      // Étiquettes
      const tagIds = new Map<string, string>();
      const tagId = async (label: string) => {
        if (!tagIds.has(label)) {
          const id = newId();
          const normalized = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          await tx.insert(tags).values({ id, tenantId, label, normalized });
          tagIds.set(label, id);
        }
        return tagIds.get(label)!;
      };

      // Offres et pipelines
      const jobInfo: Record<string, { id: string; templateId: string; stages: Record<string, { id: string; category: StageCategory }> }> = {};
      for (const j of JOBS) {
        const id = newId();
        const opened = daysAgo(j.openedDaysAgo);
        const published = j.status !== 'draft';
        await tx.insert(jobs).values({
          id,
          tenantId,
          title: j.title,
          department: j.department,
          location: j.location,
          workplaceType: j.workplaceType,
          employmentType: j.employmentType,
          description: j.description,
          salaryMin: j.salary?.[0] ?? null,
          salaryMax: j.salary?.[1] ?? null,
          currency: j.salary ? 'EUR' : null,
          salaryPeriod: j.salary ? 'yearly' : null,
          status: j.status,
          ownerId: recruiter,
          hiringManagerId: j.hm ? userIds[j.hm]! : null,
          publicSlug: published ? `${slug(j.title).replace(/\./g, '-')}-${createHash('sha256').update(j.key).digest('hex').slice(0, 8)}` : null,
          openedAt: published ? opened : null,
          publishedAt: published ? opened : null,
          closedAt: j.status === 'closed' ? daysAgo(60) : null,
          closeReason: j.status === 'closed' ? 'Poste pourvu — Stagiaire recruté' : null,
          closeReasonCode: j.status === 'closed' ? 'filled' : null,
          openings: j.key === 'fullstack' ? 2 : 1,
          createdBy: recruiter,
          createdAt: opened,
          updatedAt: opened,
        });
        const stages: Record<string, { id: string; category: StageCategory }> = {};
        for (const [position, s] of DEFAULT_STAGES.entries()) {
          const stageId = newId();
          stages[s.key] = { id: stageId, category: s.category };
          await tx.insert(jobStages).values({ id: stageId, tenantId, jobId: id, position, ...s });
        }
        let templateId: string;
        if (j.key === 'fullstack') {
          templateId = newId();
          await tx.insert(scorecardTemplates).values({ id: templateId, tenantId, jobId: id, version: 1, criteria: FULLSTACK_CRITERIA, createdBy: recruiter, createdAt: opened });
        } else {
          templateId = await createDefaultScorecard(tx, tenantId, id, recruiter);
        }
        jobInfo[j.key] = { id, stages, templateId };
        await audit('job.created', 'job', id, recruiter, opened);
        if (published) await audit('job.published', 'job', id, recruiter, opened);
      }

      // Candidats, candidatures, historique, CV
      const apps: Record<string, { applicationId: string; candidateId: string; job: string; email: string | null; first: string }> = {};
      const docs: Record<string, { id: string; checksum: string; name: string; pages: string[]; status: string }> = {};
      for (const c of CANDIDATES) {
        const candidateId = newId();
        const applied = daysAgo(c.appliedDaysAgo);
        const viaCareers = c.source === 'careers_page';
        await tx.insert(candidates).values({
          id: candidateId,
          tenantId,
          firstName: c.first,
          lastName: c.last,
          email: c.email ? `${slug(c.first)}.${slug(c.last)}@exemple.fr` : null,
          phone: `+336${String(Math.abs(hash(c.first + c.last)) % 100_000_000).padStart(8, '0')}`,
          headline: c.headline,
          city: c.city,
          country: 'France',
          linkedinUrl: c.source === 'linkedin' ? `https://www.linkedin.com/in/${slug(c.first)}-${slug(c.last)}` : null,
          createdBy: viaCareers ? null : recruiter,
          createdAt: applied,
          updatedAt: applied,
        });
        await audit('candidate.created', 'candidate', candidateId, viaCareers ? null : recruiter, applied, {
          via: viaCareers ? 'careers_page' : 'manual',
        });
        for (const label of c.tags ?? []) {
          await tx.insert(candidateTags).values({ tenantId, candidateId, tagId: await tagId(label), createdAt: applied });
        }

        const job = jobInfo[c.job]!;
        const applicationId = newId();
        apps[`${c.first} ${c.last}`] = {
          applicationId,
          candidateId,
          job: c.job,
          first: c.first,
          email: c.email ? `${slug(c.first)}.${slug(c.last)}@exemple.fr` : null,
        };
        const steps = c.path ?? [];
        // Les transitions s'étalent entre la candidature et aujourd'hui.
        const stepDates = steps.map((_, i) => new Date(applied.getTime() + ((i + 1) * (Date.now() - applied.getTime())) / (steps.length + 1.5)));
        const last = steps.at(-1);
        const finalStage = job.stages[last?.stage ?? 'new']!;
        const status = (['hired', 'rejected', 'withdrawn'] as const).find((s) => s === finalStage.category) ?? 'active';
        await tx.insert(applications).values({
          id: applicationId,
          tenantId,
          candidateId,
          jobId: job.id,
          currentStageId: finalStage.id,
          status,
          sourceId: sourceIds[c.source]!,
          ownerId: recruiter,
          appliedAt: applied,
          stageEnteredAt: stepDates.at(-1) ?? applied,
          closedAt: status === 'active' ? null : stepDates.at(-1)!,
          outcomeReason: status === 'active' ? null : (last?.reason ?? status),
          version: steps.length,
          createdAt: applied,
          updatedAt: stepDates.at(-1) ?? applied,
        });
        await tx.insert(applicationStageHistory).values({
          id: newId(),
          tenantId,
          applicationId,
          fromStageId: null,
          toStageId: job.stages.new!.id,
          actorId: viaCareers ? null : recruiter,
          changedAt: applied,
        });
        let previous = job.stages.new!.id;
        for (const [i, step] of steps.entries()) {
          const to = job.stages[step.stage]!.id;
          await tx.insert(applicationStageHistory).values({
            id: newId(),
            tenantId,
            applicationId,
            fromStageId: previous,
            toStageId: to,
            actorId: recruiter,
            reason: step.reason ?? null,
            comment: step.stage === 'interview_manager' ? 'Retour positif du premier entretien.' : null,
            changedAt: stepDates[i]!,
          });
          previous = to;
        }

        await tx.insert(candidatePrivacyRecords).values({
          id: newId(),
          tenantId,
          candidateId,
          applicationId,
          collectionSource: c.source,
          infoStatus: viaCareers ? 'informed' : 'to_inform',
          noticeVersion: viaCareers ? DEFAULT_PRIVACY_NOTICE_VERSION : null,
          noticeAt: viaCareers ? applied : null,
          infoDueAt: viaCareers ? null : new Date(applied.getTime() + 30 * DAY),
          poolConsent: (c.tags ?? []).includes('Vivier 2027'),
          createdAt: applied,
        });

        if (c.cv) {
          const pdf = cvPdf(c);
          const key = `${tenantId}/${newId()}`;
          const path = join(storageRoot, key);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, pdf, { mode: 0o600 });
          const docId = newId();
          await tx.insert(candidateDocuments).values({
            id: docId,
            tenantId,
            candidateId,
            applicationId,
            storageKey: key,
            filename: `CV ${c.first} ${c.last}.pdf`,
            mimeType: 'application/pdf',
            size: pdf.length,
            checksum: createHash('sha256').update(pdf).digest('hex'),
            scanStatus: 'clean',
            uploadedBy: viaCareers ? null : recruiter,
            createdAt: applied,
          });
          await audit('document.uploaded', 'candidate_document', docId, viaCareers ? null : recruiter, applied, {
            candidateId,
            mimeType: 'application/pdf',
            size: pdf.length,
          });
          // Texte extrait (prérequis du Copilot), comme le fait l'API après chaque dépôt.
          const extracted = await extractPages(pdf, 'application/pdf');
          const checksum = createHash('sha256').update(pdf).digest('hex');
          await tx.insert(documentTexts).values({ documentId: docId, tenantId, checksum, status: extracted.status, pages: extracted.pages, extractedAt: applied });
          docs[`${c.first} ${c.last}`] = { id: docId, checksum, name: `CV ${c.first} ${c.last}.pdf`, pages: extracted.pages, status: extracted.status };
        }
      }

      // ——— Lot 2 : équipe, entretiens, évaluations, commentaires, emails ———
      const hm = userIds.hm!;
      const interviewer = userIds.interviewer!;
      await createDefaultEmailTemplates(tx, tenantId, admin);
      await tx.insert(jobTeamMembers).values({
        id: newId(),
        tenantId,
        jobId: jobInfo.fullstack!.id,
        userId: interviewer,
        addedBy: recruiter,
        createdAt: daysAgo(30),
      });
      await audit('job.team_member_added', 'job', jobInfo.fullstack!.id, recruiter, daysAgo(30), { userId: interviewer });

      const TZ = 'Europe/Paris';
      /** Instant UTC d'une heure locale à Paris, `days` jours après aujourd'hui. */
      const parisAt = (days: number, time: string) => zonedTimeToUtc(utcToZonedParts(new Date(Date.now() + days * DAY).toISOString(), TZ).date, time, TZ)!;
      type Score = { by: string; levels: Record<string, ScoreLevel>; notes?: Record<string, string>; comment?: string; recommendation?: Recommendation };
      const planInterview = async (o: {
        candidate: string;
        kind: InterviewKind;
        days: number;
        time: string;
        minutes: number;
        participants: string[];
        location?: string;
        meetingUrl?: string;
        instructions?: string;
        cancelReason?: string;
        scorecards?: Score[];
        drafts?: Score[];
      }) => {
        const a = apps[o.candidate]!;
        const startAt = parisAt(o.days, o.time);
        const endAt = new Date(startAt.getTime() + o.minutes * 60_000);
        const createdAt = new Date(Math.min(startAt.getTime() - 3 * DAY, Date.now() - DAY));
        const id = newId();
        await tx.insert(interviews).values({
          id,
          tenantId,
          applicationId: a.applicationId,
          jobId: jobInfo[a.job]!.id,
          kind: o.kind,
          status: o.cancelReason ? 'cancelled' : 'scheduled',
          startAt,
          endAt,
          timezone: TZ,
          location: o.location ?? null,
          meetingUrl: o.meetingUrl ?? null,
          instructions: o.instructions ?? null,
          cancelReason: o.cancelReason ?? null,
          cancelledAt: o.cancelReason ? new Date(createdAt.getTime() + DAY) : null,
          sequence: o.cancelReason ? 1 : 0,
          createdBy: recruiter,
          version: o.cancelReason ? 1 : 0,
          createdAt,
          updatedAt: createdAt,
        });
        for (const userId of o.participants) await tx.insert(interviewParticipants).values({ tenantId, interviewId: id, userId, createdAt });
        await tx.insert(interviewEvents).values({ id: newId(), tenantId, interviewId: id, applicationId: a.applicationId, type: 'scheduled', actorId: recruiter, startAt, timezone: TZ, createdAt });
        await audit('interview.scheduled', 'interview', id, recruiter, createdAt, { applicationId: a.applicationId });
        if (o.cancelReason) {
          const at = new Date(createdAt.getTime() + DAY);
          await tx.insert(interviewEvents).values({ id: newId(), tenantId, interviewId: id, applicationId: a.applicationId, type: 'cancelled', actorId: recruiter, startAt, timezone: TZ, reason: o.cancelReason, createdAt: at });
          await audit('interview.cancelled', 'interview', id, recruiter, at, { applicationId: a.applicationId });
        }
        const write = async (sc: Score, submitted: boolean, i: number) => {
          const submissionId = newId();
          const at = new Date(Math.min(endAt.getTime() + (2 + i * 3) * 3_600_000, Date.now() - 3_600_000));
          const answers = Object.fromEntries(Object.entries(sc.levels).map(([k, level]) => [k, { level, note: sc.notes?.[k] ?? null }]));
          await tx.insert(scorecardSubmissions).values({
            id: submissionId,
            tenantId,
            interviewId: id,
            interviewerId: sc.by,
            templateId: jobInfo[a.job]!.templateId,
            answers,
            comment: sc.comment ?? null,
            recommendation: sc.recommendation ?? null,
            status: submitted ? 'submitted' : 'draft',
            submittedAt: submitted ? at : null,
            version: 1,
            createdAt: at,
            updatedAt: at,
          });
          if (submitted) {
            await tx.insert(scorecardEvents).values({ id: newId(), tenantId, submissionId, applicationId: a.applicationId, type: 'submitted', actorId: sc.by, createdAt: at });
            await audit('scorecard.submitted', 'scorecard', submissionId, sc.by, at, { interviewId: id });
          }
        };
        for (const [i, sc] of (o.scorecards ?? []).entries()) await write(sc, true, i);
        for (const [i, sc] of (o.drafts ?? []).entries()) await write(sc, false, i);
        return id;
      };

      // Émilie : entretien technique passé, deux évaluations soumises.
      await planInterview({
        candidate: 'Émilie Chevalier',
        kind: 'technical',
        days: -8,
        time: '14:00',
        minutes: 90,
        participants: [hm, interviewer],
        location: 'Lumen Studio, 12 rue de la République, Lyon — salle Rhône',
        instructions: 'Revue de code sur un exercice préparé, puis échange sur l’architecture d’une API multi-tenant.',
        scorecards: [
          {
            by: hm,
            levels: { competences_metier: 'exceeds', experience_pertinente: 'meets', communication: 'exceeds' },
            notes: { competences_metier: 'A identifié deux problèmes de concurrence dans l’exercice et proposé un verrou optimiste.' },
            comment: 'Explications claires, questions pertinentes sur notre organisation.',
            recommendation: 'continue',
          },
          {
            by: interviewer,
            levels: { competences_metier: 'meets', experience_pertinente: 'meets', communication: 'meets' },
            notes: { experience_pertinente: 'Quatre ans sur une plateforme SaaS B2B, migrations de schéma en production.' },
            recommendation: 'continue',
          },
        ],
      });

      // Julien : entretien passé depuis plus de 24 h, Julie a évalué, Thomas pas encore (évaluation en retard).
      const julienInterview = await planInterview({
        candidate: 'Julien Mercier',
        kind: 'video',
        days: -3,
        time: '10:00',
        minutes: 60,
        participants: [hm, interviewer],
        meetingUrl: 'https://visio.exemple.fr/lumen-julien-mercier',
        instructions: 'Approfondir l’expérience front-end (React) et la conduite de projets en autonomie.',
        scorecards: [
          {
            by: hm,
            levels: { competences_metier: 'meets', experience_pertinente: 'to_explore', communication: 'meets' },
            notes: { experience_pertinente: 'Peu d’exemples concrets sur React ; à vérifier lors d’un exercice.' },
            recommendation: 'unsure',
          },
        ],
      });

      // Nicolas : entretien RH demain avec Karim et Thomas (brouillon déjà commencé par Thomas).
      const nicolasInterview = await planInterview({
        candidate: 'Nicolas Faure',
        kind: 'video',
        days: 1,
        time: '10:30',
        minutes: 45,
        participants: [recruiter, interviewer],
        meetingUrl: 'https://visio.exemple.fr/lumen-nicolas-faure',
        instructions: 'Présentation du poste, attentes, disponibilité. Thomas : questions sur l’encadrement d’équipe.',
        drafts: [{ by: interviewer, levels: {}, notes: { competences_metier: 'Préparer : demander un exemple de revue de code menée avec un junior.' } }],
      });

      // Sarah : entretien sur site dans 3 jours avec Karim et Julie.
      await planInterview({
        candidate: 'Sarah Benali',
        kind: 'onsite',
        days: 3,
        time: '15:00',
        minutes: 60,
        participants: [recruiter, hm],
        location: 'Lumen Studio, 12 rue de la République, Lyon',
      });

      // Yanis : entretien annulé (désistement).
      await planInterview({
        candidate: 'Yanis Perrin',
        kind: 'phone',
        days: -5,
        time: '11:00',
        minutes: 30,
        participants: [recruiter],
        location: 'Appel au numéro du profil',
        cancelReason: 'Le candidat a accepté une autre offre.',
      });

      // Élodie (Product Designer) : étude de cas passée, évaluée par Karim.
      await planInterview({
        candidate: 'Élodie Garnier',
        kind: 'case_study',
        days: -4,
        time: '09:30',
        minutes: 120,
        participants: [recruiter],
        location: 'Lumen Studio, Lyon',
        scorecards: [
          {
            by: recruiter,
            levels: { competences_metier: 'exceeds', experience_pertinente: 'exceeds', communication: 'meets' },
            comment: 'Étude de cas restituée avec des parcours utilisateurs testés auprès de trois personnes.',
            recommendation: 'continue',
          },
        ],
      });

      // Commentaires d'équipe et notes privées.
      const comment = async (candidate: string, authorId: string, body: string, days: number, visibility: 'team' | 'private' = 'team') => {
        const at = daysAgo(days);
        const id = newId();
        await tx.insert(comments).values({ id, tenantId, applicationId: apps[candidate]!.applicationId, authorId, body, visibility, createdAt: at, updatedAt: at });
        await audit('comment.created', 'comment', id, authorId, at, { visibility });
      };
      await comment('Émilie Chevalier', hm, 'Très bon entretien technique. Je propose de passer à l’offre rapidement, une autre entreprise est en cours.', 7);
      await comment('Émilie Chevalier', recruiter, 'Prétentions salariales confirmées dans la fourchette haute. Disponible sous un mois.', 6, 'private');
      await comment('Julien Mercier', recruiter, 'Thomas, peux-tu ajouter ton évaluation ? Julie attend ton avis avant de décider.', 1);
      await comment('Nicolas Faure', recruiter, 'Cooptation par Thomas. Profil senior, encadrement de trois développeurs actuellement.', 10);
      await comment('Maxime Girard', recruiter, 'À rappeler mardi : il préfère être contacté en fin de journée.', 2, 'private');

      // Emails déjà envoyés aux candidats.
      const templateIds = Object.fromEntries(
        (await tx.select({ id: emailTemplates.id, name: emailTemplates.name }).from(emailTemplates).where(eq(emailTemplates.tenantId, tenantId))).map((t) => [t.name, t.id]),
      );
      const email = async (candidate: string, template: string | null, subject: string, body: string, days: number, status: 'sent' | 'failed' | 'delivered' | 'bounced' = 'sent') => {
        const a = apps[candidate]!;
        if (!a.email) return;
        const at = daysAgo(days);
        const id = newId();
        await tx.insert(communications).values({
          id,
          tenantId,
          applicationId: a.applicationId,
          candidateId: a.candidateId,
          templateId: template ? (templateIds[template] ?? null) : null,
          recipient: a.email,
          subject,
          body,
          status,
          providerId: status !== 'failed' ? `demo-${id.slice(-8)}` : null,
          errorCode: status === 'failed' ? 'PROVIDER_ERROR' : status === 'bounced' ? 'BOUNCED' : null,
          sentAt: status !== 'failed' ? at : null,
          createdBy: recruiter,
          createdAt: at,
          updatedAt: at,
        });
        await audit('email.queued', 'communication', id, recruiter, at, { applicationId: a.applicationId });
      };
      await email(
        'Nicolas Faure',
        'Invitation à un entretien',
        'Entretien pour le poste Développeur·se Full-stack',
        'Bonjour Nicolas,\n\nMerci pour votre candidature. Nous vous proposons un entretien en visio demain à 10:30.\n\nBien cordialement,\nKarim Haddad\nLumen Studio',
        2,
        'delivered',
      );
      await email(
        'Antoine Blanc',
        'Réponse après étude du dossier',
        'Votre candidature au poste Développeur·se Full-stack',
        'Bonjour Antoine,\n\nMerci pour l’intérêt porté à Lumen Studio. Après étude de votre dossier, nous ne donnerons pas suite pour ce poste.\n\nBien cordialement,\nKarim Haddad\nLumen Studio',
        8,
        'bounced',
      );
      await email(
        'Chloé Roux',
        'Demande d’informations complémentaires',
        'Quelques précisions sur votre candidature',
        'Bonjour Chloé,\n\nPourriez-vous nous indiquer vos disponibilités et votre préavis ?\n\nBien cordialement,\nKarim Haddad\nLumen Studio',
        5,
        'failed',
      );

      // ——— Lot 3 : notice, conservation, automatisations, notifications, demandes RGPD ———
      const noticeBody = [
        'Lumen Studio traite les informations de votre candidature (identité, coordonnées, CV, échanges et évaluations) pour gérer ce recrutement : étude du dossier, organisation des entretiens et réponse à votre candidature. Base légale : mesures précontractuelles prises à votre demande.',
        'Seules les personnes impliquées dans le recrutement (équipe RH, manager du poste, personnes qui vous reçoivent en entretien) y ont accès. Notre éditeur de logiciel de recrutement agit comme sous-traitant, avec un hébergement dans l’Union européenne.',
        'Si votre candidature n’est pas retenue, votre dossier est archivé à accès restreint 30 jours après la réponse, puis supprimé au bout de 5 ans. Si vous acceptez de rejoindre notre vivier, vos informations sont conservées 24 mois après le dernier contact.',
        'Vous pouvez demander l’accès, la rectification, l’effacement ou la limitation de vos données, et vous opposer au vivier, en écrivant à dpo@lumen-studio.example. Vous pouvez aussi saisir la CNIL.',
        'Aucune décision n’est prise de façon automatisée : chaque candidature est étudiée par une personne.',
      ].join('\n\n');
      await tx.insert(privacyNotices).values({ id: newId(), tenantId, version: 1, body: noticeBody, publishedBy: admin, publishedAt: daysAgo(60) });
      await audit('privacy_notice.published', 'privacy_notice', tenantId, admin, daysAgo(60), { version: 1 });
      // Les candidatures reçues depuis la publication référencent la notice v1.
      await tx.execute(sql`UPDATE candidate_privacy_records SET notice_version = 'v1'
        WHERE tenant_id = ${tenantId} AND info_status = 'informed' AND created_at >= ${daysAgo(60)}`);

      await tx.insert(reminderSettings).values({ tenantId, enabled: true, delayHours: 24, businessDaysOnly: true, intervalHours: 24, maxReminders: 3, sendEmail: false, updatedBy: admin });

      // Archive probatoire : candidatures refusées du stage Data (clôturé), au-delà de 30 jours.
      const archiveApp = async (name: string, days: number, candidateToo: boolean) => {
        const a = apps[name]!;
        await tx.update(applications).set({ archivedAt: daysAgo(days) }).where(eq(applications.id, a.applicationId));
        if (candidateToo) await tx.update(candidates).set({ archivedAt: daysAgo(days) }).where(eq(candidates.id, a.candidateId));
      };
      await archiveApp('Paul Muller', 30, true);
      // Jade a rejoint le vivier : sa candidature est archivée, son profil reste actif jusqu'à l'échéance.
      await archiveApp('Jade Marchand', 30, false);
      await tx.update(candidates).set({ poolUntil: new Date(Date.now() + 700 * DAY) }).where(eq(candidates.id, apps['Jade Marchand']!.candidateId));
      await tx.update(candidates).set({ poolUntil: new Date(Date.now() + 710 * DAY) }).where(eq(candidates.id, apps['Manon Gauthier']!.candidateId));

      // Ancien profil de vivier arrivé à échéance : tâche de revue en attente.
      const bastienId = newId();
      await tx.insert(candidates).values({
        id: bastienId,
        tenantId,
        firstName: 'Bastien',
        lastName: 'Noël',
        email: 'bastien.noel@exemple.fr',
        headline: 'Développeur mobile',
        city: 'Lyon',
        poolUntil: daysAgo(6),
        createdBy: recruiter,
        createdAt: daysAgo(30 * 25),
        updatedAt: daysAgo(30 * 24),
      });
      await tx.insert(candidatePrivacyRecords).values({ id: newId(), tenantId, candidateId: bastienId, collectionSource: 'event', infoStatus: 'informed', noticeVersion: DEFAULT_PRIVACY_NOTICE_VERSION, noticeAt: daysAgo(30 * 25), poolConsent: true, createdBy: recruiter, createdAt: daysAgo(30 * 25) });
      await tx.insert(retentionTasks).values({ id: newId(), tenantId, candidateId: bastienId, kind: 'pool_expired', dueAt: daysAgo(6), createdAt: daysAgo(1) });

      // Gel légal : réclamation en cours.
      await tx.update(candidates).set({ legalHoldReason: 'Réclamation reçue le 12/12 : conserver le dossier jusqu’à sa clôture.', legalHoldAt: daysAgo(17) }).where(eq(candidates.id, apps['Rayan Michel']!.candidateId));
      await audit('privacy.legal_hold_set', 'candidate', apps['Rayan Michel']!.candidateId, admin, daysAgo(17));

      await tx.insert(privacySettings).values({
        tenantId,
        version: 1,
        updatedBy: admin,
        updatedAt: daysAgo(60),
        lastRunAt: daysAgo(1),
        lastRunSummary: { applicationsArchived: 2, candidatesArchived: 1, poolScheduled: 0, tasksCreated: 1, anonymized: 0, skippedLegalHold: 0 },
      });
      await audit('retention.job.executed', 'tenant', tenantId, null, daysAgo(1), { applicationsArchived: 2, candidatesArchived: 1, tasksCreated: 1, mode: 'review' });

      // Automatisations : une règle active (notification du manager), un brouillon d'email.
      const notifyRule = newId();
      await tx.insert(automationRules).values({
        id: notifyRule,
        tenantId,
        name: 'Prévenir le manager des nouvelles candidatures',
        trigger: 'application.created',
        conditions: { jobId: null, stageCategory: null, sourceKey: null },
        action: { type: 'notify', recipients: 'hiring_manager' },
        status: 'active',
        version: 1,
        activatedAt: daysAgo(20),
        createdBy: recruiter,
        updatedBy: recruiter,
        createdAt: daysAgo(20),
        updatedAt: daysAgo(20),
      });
      await audit('automation_rule.activated', 'automation_rule', notifyRule, recruiter, daysAgo(20), { version: 1 });
      await tx.insert(automationRules).values({
        id: newId(),
        tenantId,
        name: 'Accusé de réception des cooptations',
        trigger: 'application.created',
        conditions: { jobId: null, stageCategory: null, sourceKey: 'referral' },
        action: { type: 'send_email', templateId: templateIds['Demande d’informations complémentaires'] ?? Object.values(templateIds)[0]! },
        delayMinutes: 60,
        status: 'draft',
        createdBy: recruiter,
        updatedBy: recruiter,
        createdAt: daysAgo(3),
        updatedAt: daysAgo(3),
      });

      const notify = async (userId: string, type: string, title: string, link: string, days: number, opts: { body?: string; read?: boolean; dedupeKey?: string } = {}) => {
        await tx.insert(notifications).values({
          id: newId(),
          tenantId,
          userId,
          type,
          title,
          body: opts.body ?? null,
          link,
          dedupeKey: opts.dedupeKey ?? null,
          readAt: opts.read ? daysAgo(days) : null,
          createdAt: daysAgo(days),
        });
      };
      for (const name of ['Léa Fontaine', 'Hugo Lambert', 'Inès Robin']) {
        const a = apps[name]!;
        if (a.job !== 'fullstack') continue;
        const days = name === 'Inès Robin' ? 1 : name === 'Léa Fontaine' ? 2 : 3;
        const runId = newId();
        await tx.insert(automationRuns).values({ id: runId, tenantId, ruleId: notifyRule, ruleVersion: 1, eventId: newId(), applicationId: a.applicationId, status: 'executed', detail: '1 notification(s)', executedAt: daysAgo(days), createdAt: daysAgo(days) });
        await notify(hm, 'automation', `Nouvelle candidature : ${name} — Développeur·se Full-stack`, `/app/applications/${a.applicationId}`, days, {
          body: 'Règle « Prévenir le manager des nouvelles candidatures »',
          read: days > 2,
          dedupeKey: `run:${runId}`,
        });
      }
      // Rappel d'évaluation en retard pour Thomas (et copie au recruteur).
      await tx.insert(scorecardReminders).values({ id: newId(), tenantId, interviewId: julienInterview, userId: interviewer, count: 1, lastSentAt: daysAgo(1) });
      await notify(interviewer, 'scorecard.reminder', 'Évaluation attendue : Julien Mercier — Développeur·se Full-stack', `/app/interviews/${julienInterview}`, 1, { dedupeKey: `reminder:${julienInterview}:${interviewer}:1` });
      await notify(recruiter, 'scorecard.reminder_owner', 'Évaluation en retard de Thomas Petit : Julien Mercier', `/app/interviews/${julienInterview}`, 1, { dedupeKey: `reminder-owner:${julienInterview}:${interviewer}:1` });
      await notify(admin, 'retention.tasks', '1 échéance(s) de conservation à traiter', '/app/settings/privacy?tab=tasks', 1, {
        body: 'Validez l’anonymisation ou documentez la raison de conserver.',
        dedupeKey: `retention:${daysAgo(1).toISOString().slice(0, 10)}`,
      });

      // Demandes de droits : un effacement à traiter, un accès déjà traité.
      const antoine = apps['Antoine Blanc']!;
      const erasureId = newId();
      await tx.insert(privacyRequests).values({
        id: erasureId,
        tenantId,
        candidateId: antoine.candidateId,
        type: 'erasure',
        requesterName: 'Antoine Blanc',
        requesterEmail: antoine.email ?? 'antoine.blanc@exemple.fr',
        details: 'Email reçu sur l’adresse DPO : « Merci de supprimer toutes mes données. »',
        receivedAt: daysAgo(4),
        dueAt: new Date(daysAgo(4).getTime() + 30 * DAY),
        createdBy: recruiter,
        createdAt: daysAgo(4),
        updatedAt: daysAgo(4),
      });
      await tx.insert(privacyRequestEvents).values({ id: newId(), tenantId, requestId: erasureId, type: 'received', note: 'Demande reçue par email.', actorId: recruiter, createdAt: daysAgo(4) });
      await audit('privacy.request.created', 'privacy_request', erasureId, recruiter, daysAgo(4), { type: 'erasure' });

      const paul = apps['Paul Muller']!;
      const accessId = newId();
      const accessKey = `${tenantId}/${newId()}`;
      const accessPath = join(storageRoot, accessKey);
      await mkdir(dirname(accessPath), { recursive: true });
      await writeFile(
        accessPath,
        JSON.stringify({ generatedAt: daysAgo(9).toISOString(), profile: { firstName: 'Paul', lastName: 'Muller', email: paul.email, city: 'Grenoble' }, applications: [{ job: 'Stage Data Analyst', status: 'rejected', outcomeReason: 'position_filled' }] }, null, 2),
        { mode: 0o600 },
      );
      await tx.insert(privacyRequests).values({
        id: accessId,
        tenantId,
        candidateId: paul.candidateId,
        type: 'access',
        status: 'completed',
        requesterName: 'Paul Muller',
        requesterEmail: paul.email ?? 'paul.muller@exemple.fr',
        receivedAt: daysAgo(12),
        dueAt: new Date(daysAgo(12).getTime() + 30 * DAY),
        identityMethod: 'Réponse depuis l’adresse email connue du dossier.',
        outcome: 'done',
        resolution: 'Copie des données transmise par email le jour même.',
        accessExportKey: accessKey,
        createdBy: admin,
        completedBy: admin,
        completedAt: daysAgo(9),
        version: 2,
        createdAt: daysAgo(12),
        updatedAt: daysAgo(9),
      });
      for (const [type, note, days] of [
        ['received', null, 12],
        ['verified', 'Réponse depuis l’adresse email connue du dossier.', 11],
        ['completed:done', 'Copie des données transmise par email le jour même.', 9],
      ] as const) {
        await tx.insert(privacyRequestEvents).values({ id: newId(), tenantId, requestId: accessId, type, note, actorId: admin, createdAt: daysAgo(days) });
      }
      await audit('privacy.request.completed', 'privacy_request', accessId, admin, daysAgo(9), { type: 'access', outcome: 'done' });

      // ——— Copilot IA (fournisseur simulé) ———
      const model = APPROVED_MODELS[0]!;
      const provider = new SimulatedProvider();
      const aiNoticeAt = daysAgo(30);
      await tx.insert(privacyNotices).values({ id: newId(), tenantId, version: 2, body: `${noticeBody}\n\n${aiNoticeSection('Lumen Studio')}`, publishedBy: admin, publishedAt: aiNoticeAt });
      await audit('privacy_notice.published', 'privacy_notice', tenantId, admin, aiNoticeAt, { version: 2, ai: true });
      await audit('ai.notice.published', 'ai_settings', tenantId, admin, aiNoticeAt, { noticeVersion: 2 });
      await tx.execute(sql`UPDATE candidate_privacy_records SET notice_version = 'v2'
        WHERE tenant_id = ${tenantId} AND info_status = 'informed' AND created_at >= ${aiNoticeAt}`);
      await tx.insert(aiSettings).values({ tenantId, enabled: true, missingNoticePolicy: 'review', aiNoticeVersion: 2, version: 2, updatedBy: admin, updatedAt: daysAgo(29) });
      await audit('ai.settings.updated', 'ai_settings', tenantId, admin, daysAgo(29), { enabled: true, missingNoticePolicy: 'review' });

      const fullstackCriteria = FULLSTACK_CRITERIA.map(normalizeCriterion);
      const analyze = async (name: string, o: { daysAgo: number; review?: 'all' | string[]; staleDocuments?: boolean }) => {
        const a = apps[name]!;
        const doc = docs[name];
        const [cand] = await tx.select().from(candidates).where(eq(candidates.id, a.candidateId));
        const documents = doc ? [{ id: doc.id, pages: doc.pages.map((p) => pseudonymize(p, cand!)) }] : [];
        const result = validateScreening(await provider.screen({ promptVersion: model.promptVersions.screening, criteria: fullstackCriteria, documents }), fullstackCriteria, documents);
        const [record] = await tx.select().from(candidatePrivacyRecords).where(eq(candidatePrivacyRecords.candidateId, a.candidateId));
        const covered = record?.infoStatus === 'informed' && record.noticeVersion === 'v2';
        const limitations = [
          ...(covered ? [] : ['La personne n’a pas encore reçu la mention IA de la notice : analyse à signaler pour revue DPO.']),
          ...result.limitations,
          ...(doc?.status === 'empty' ? [`« ${doc.name} » ne contient pas de texte exploitable (document scanné ?).`] : []),
        ];
        const at = daysAgo(o.daysAgo);
        const id = newId();
        const reviewedAt = o.review === 'all' ? new Date(at.getTime() + 3_600_000) : null;
        await tx.insert(aiAnalysisRuns).values({
          id,
          tenantId,
          applicationId: a.applicationId,
          jobId: jobInfo[a.job]!.id,
          templateId: jobInfo[a.job]!.templateId,
          criteriaVersion: 1,
          documents: doc
            ? [{ id: doc.id, checksum: o.staleDocuments ? 'version-precedente-du-cv' : doc.checksum, name: doc.name, status: doc.status, pages: doc.pages.length }]
            : [],
          provider: model.provider,
          modelVersion: modelLabel(model),
          promptVersion: model.promptVersions.screening,
          status: o.review === 'all' ? 'reviewed' : 'ready_for_review',
          category: result.category,
          output: result.output,
          limitations,
          attempts: 1,
          requestedBy: recruiter,
          reviewedBy: o.review === 'all' ? recruiter : null,
          reviewedAt,
          createdAt: at,
          completedAt: new Date(at.getTime() + 20_000),
        });
        await audit('ai.screening.requested', 'ai_analysis', id, recruiter, at, { applicationId: a.applicationId, criteriaVersion: 1, modelVersion: modelLabel(model), noticeCovered: covered });
        await audit('ai.screening.completed', 'ai_analysis', id, null, new Date(at.getTime() + 20_000), {
          applicationId: a.applicationId,
          category: result.category,
          modelVersion: modelLabel(model),
          promptVersion: model.promptVersions.screening,
          criteriaVersion: 1,
          documents: documents.length,
        });
        const toReview = o.review === 'all' ? result.output.assessments.filter((x) => x.evidenceStatus !== 'not_applicable').map((x) => x.criterionKey) : (o.review ?? []);
        for (const [i, key] of toReview.entries()) {
          const rAt = new Date(at.getTime() + (10 + i) * 60_000);
          await tx.insert(aiReviews).values({ id: newId(), tenantId, runId: id, criterionKey: key, decision: 'confirmed', reviewerId: recruiter, createdAt: rAt });
          await audit('ai.review.recorded', 'ai_analysis', id, recruiter, rAt, { applicationId: a.applicationId, criterionKey: key, decision: 'confirmed', criteriaVersion: 1 });
        }
        if (reviewedAt) await audit('ai.review.completed', 'ai_analysis', id, recruiter, reviewedAt, { applicationId: a.applicationId, originalConsulted: true });
        return { id, result };
      };
      await analyze('Émilie Chevalier', { daysAgo: 20, review: 'all' });
      await analyze('Julien Mercier', { daysAgo: 6 });
      const nicolasRun = await analyze('Nicolas Faure', { daysAgo: 4, review: ['competences_metier', 'experience_pertinente', 'tests_automatises'] });
      await analyze('Sarah Benali', { daysAgo: 3 });
      await analyze('Maxime Girard', { daysAgo: 2 });
      await analyze('Chloé Roux', { daysAgo: 7, staleDocuments: true });

      // Guide d'entretien de Nicolas, partagé à l'entretien de demain (Karim et Thomas).
      const nicolas = apps['Nicolas Faure']!;
      const clarifications = nicolasRun.result.output.assessments
        .filter((x) => x.criterionKey === 'tests_automatises' && x.evidenceStatus === 'ambiguous')
        .map((x) => ({
          criterionKey: x.criterionKey,
          label: 'Tests automatisés',
          status: 'ambiguous' as const,
          quote: x.evidence[0]?.quote.slice(0, 160) ?? null,
          source: x.evidence[0] ? { documentId: x.evidence[0].documentId, page: x.evidence[0].page } : null,
        }));
      const guideQuestions = validateGuide(
        await provider.interviewGuide({
          promptVersion: model.promptVersions.guide,
          language: 'fr',
          durationMinutes: 45,
          jobTitle: 'Développeur·se Full-stack',
          criteria: fullstackCriteria.filter((c) => c.stage !== 'screening'),
          clarifications,
        }),
        45,
        new Set(fullstackCriteria.map((c) => c.key)),
      );
      const guideId = newId();
      const guideAt = daysAgo(2);
      const editedQuestions = [
        ...guideQuestions,
        {
          id: `q${guideQuestions.length + 1}`,
          criterionKey: null,
          type: 'situation' as const,
          core: false,
          question: 'Comment organiseriez-vous l’accueil d’un développeur junior dans une équipe de cinq personnes ?',
          context: 'Question ajoutée par Karim : le poste comprend du mentorat.',
          source: null,
          minutes: 5,
          indicators: ['Étapes concrètes', 'Exemple vécu'],
        },
      ];
      await tx.insert(interviewGuides).values({
        id: guideId,
        tenantId,
        applicationId: nicolas.applicationId,
        jobId: jobInfo.fullstack!.id,
        interviewId: nicolasInterview,
        runId: nicolasRun.id,
        criteriaVersion: 1,
        language: 'fr',
        durationMinutes: 45,
        status: 'shared',
        questions: editedQuestions,
        modelVersion: modelLabel(model),
        promptVersion: model.promptVersions.guide,
        version: 2,
        generatedBy: recruiter,
        updatedBy: recruiter,
        sharedBy: recruiter,
        sharedAt: new Date(guideAt.getTime() + 2 * 3_600_000),
        createdAt: guideAt,
        updatedAt: new Date(guideAt.getTime() + 3_600_000),
      });
      await tx.insert(interviewGuideVersions).values({ id: newId(), tenantId, guideId, version: 1, questions: guideQuestions, authorId: recruiter, createdAt: guideAt });
      await tx.insert(interviewGuideVersions).values({ id: newId(), tenantId, guideId, version: 2, questions: editedQuestions, authorId: recruiter, createdAt: new Date(guideAt.getTime() + 3_600_000) });
      await audit('ai.guide.generated', 'interview_guide', guideId, recruiter, guideAt, { applicationId: nicolas.applicationId, criteriaVersion: 1, modelVersion: modelLabel(model), promptVersion: model.promptVersions.guide, questions: guideQuestions.length, clarifications: clarifications.length });
      await audit('ai.guide.updated', 'interview_guide', guideId, recruiter, new Date(guideAt.getTime() + 3_600_000), { applicationId: nicolas.applicationId, version: 2, questions: editedQuestions.length });
      await audit('ai.guide.shared', 'interview_guide', guideId, recruiter, new Date(guideAt.getTime() + 2 * 3_600_000), { applicationId: nicolas.applicationId, interviewId: nicolasInterview, version: 2 });

      // Brouillon de refus pour Rayan (refus décidé dans le pipeline : conditions incompatibles).
      const rayan = apps['Rayan Michel']!;
      const draft = validateDraft(
        await provider.rejectionDraft({ promptVersion: model.promptVersions.rejection, language: 'fr', reason: 'scope_mismatch', criterionLabel: null, detail: null, detailedFeedback: true }),
      );
      const draftId = newId();
      await tx.insert(rejectionDrafts).values({
        id: draftId,
        tenantId,
        applicationId: rayan.applicationId,
        reason: 'scope_mismatch',
        detailedFeedback: true,
        language: 'fr',
        subject: draft.subject,
        body: draft.body,
        generatedReason: JSON.stringify(['scope_mismatch', null, null]),
        modelVersion: modelLabel(model),
        promptVersion: model.promptVersions.rejection,
        generatedBy: recruiter,
        reasonConfirmedBy: recruiter,
        reasonConfirmedAt: daysAgo(1),
        createdAt: daysAgo(1),
        updatedAt: daysAgo(1),
      });
      await audit('ai.rejection.drafted', 'rejection_draft', draftId, recruiter, daysAgo(1), { applicationId: rayan.applicationId, reason: 'scope_mismatch', criterionKey: null, detailedFeedback: true, modelVersion: modelLabel(model) });

      // ——— Lot 4 : connecteurs (fournisseurs simulés, aucun appel externe) ———
      // Les jetons sont émis par le « monde » simulé et stockés chiffrés, comme après un vrai OAuth.
      const web = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
      const connection = async (o: { userId: string | null; provider: 'google_calendar' | 'microsoft_calendar' | 'slack'; account: string; status: 'active' | 'expired'; days: number; settings: Record<string, unknown>; error?: string }) => {
        const calendar = o.provider !== 'slack';
        await world.ensureAccount(o.provider, o.account, calendar ? { calendars: [{ id: 'primary', name: 'Agenda principal' }, { id: 'recrutement', name: 'Recrutement' }] } : { channels: [{ id: 'C-RECRUTEMENT', name: 'recrutement' }, { id: 'C-GENERAL', name: 'general' }, { id: 'C-TECH-HIRING', name: 'tech-hiring' }] });
        const scopes = PROVIDER_INFO[o.provider].scopes.flatMap((x) => x.scope.split(' '));
        const tokens = await world.issueTokens(o.provider, o.account, scopes, calendar);
        const id = newId();
        await tx.insert(integrationConnections).values({
          id,
          tenantId,
          userId: o.userId,
          provider: o.provider,
          kind: calendar ? 'calendar' : 'chat',
          status: o.status,
          account: o.account,
          scopes,
          encryptedTokens: cipher.encryptJson({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt?.toISOString() ?? null }),
          tokenExpiresAt: tokens.expiresAt,
          settings: o.settings,
          lastSyncAt: o.status === 'active' ? daysAgo(0) : daysAgo(2),
          lastErrorCode: o.error ?? null,
          lastErrorAt: o.error ? daysAgo(1) : null,
          connectedBy: o.userId ?? admin,
          createdAt: daysAgo(o.days),
          updatedAt: daysAgo(o.error ? 1 : o.days),
        });
        await audit('integration.connected', 'integration_connection', id, o.userId ?? admin, daysAgo(o.days), { provider: o.provider });
        return id;
      };

      // Karim : Google Agenda actif, avec des plages occupées hors TalentFlow ; ses entretiens à venir sont synchronisés au démarrage de l'API.
      await connection({ userId: recruiter, provider: 'google_calendar', account: 'karim.haddad@agenda.simule', status: 'active', days: 20, settings: { syncEnabled: true, calendarId: 'primary' } });
      const block = (days: number, from: string, to: string) => ({ start: parisAt(days, from).toISOString(), end: parisAt(days, to).toISOString() });
      await world.put('google_calendar', 'account', 'karim.haddad@agenda.simule', 'karim.haddad@agenda.simule', {
        calendars: [{ id: 'primary', name: 'Agenda principal' }, { id: 'recrutement', name: 'Recrutement' }],
        busy: [block(1, '14:00', '15:00'), block(2, '09:00', '10:30'), block(3, '11:00', '12:00')],
      });
      await tx.insert(schema.outboxEvents).values({ id: newId(), tenantId, type: 'calendar.backfill', payload: { userId: recruiter } });

      // Thomas : Microsoft 365 dont l'autorisation a été retirée ; l'entretien de Nicolas est « À resynchroniser ».
      const thomasConn = await connection({ userId: interviewer, provider: 'microsoft_calendar', account: 'thomas.petit@agenda.simule', status: 'expired', days: 30, settings: { syncEnabled: true, calendarId: 'primary' }, error: 'invalid_grant' });
      await world.setFault('microsoft_calendar', 'thomas.petit@agenda.simule', 'invalid_grant');
      await tx.insert(calendarSyncs).values({
        id: newId(),
        tenantId,
        interviewId: nicolasInterview,
        userId: interviewer,
        connectionId: thomasConn,
        provider: 'microsoft_calendar',
        calendarId: 'primary',
        status: 'failed',
        attempts: 1,
        lastErrorCode: 'invalid_grant',
        lastErrorAt: daysAgo(1),
        createdAt: daysAgo(2),
        updatedAt: daysAgo(1),
      });
      await audit('integration.expired', 'integration_connection', thomasConn, null, daysAgo(1), { provider: 'microsoft_calendar', code: 'invalid_grant' });
      await notify(interviewer, 'integration.expired', 'Votre agenda Microsoft 365 doit être reconnecté', '/app/settings/integrations', 1, {
        body: 'L’autorisation a été retirée chez le fournisseur. Vos entretiens restent dans TalentFlow ; reconnectez l’agenda pour les resynchroniser.',
        dedupeKey: `integration-expired:${thomasConn}`,
      });

      // Sophie (Admin) : Slack connecté au canal #recrutement, avec un journal d'envois.
      const slackConn = await connection({
        userId: null,
        provider: 'slack',
        account: 'Lumen Studio',
        status: 'active',
        days: 25,
        settings: { channelId: 'C-RECRUTEMENT', channelName: 'recrutement', events: ['application_received', 'interview_tomorrow', 'scorecard_overdue'] },
      });
      const fullstackId = jobInfo.fullstack!.id;
      const deliveries: { event: string; key: string; text: string; days: number; status: 'sent' | 'failed'; errorCode?: string }[] = [
        { event: 'test', key: 'test:seed', text: 'Notification de test TalentFlow : la connexion à Slack fonctionne.', days: 25, status: 'sent' },
        { event: 'application_received', key: `application:${apps['Hugo Lambert']!.applicationId}`, text: `Nouvelle candidature reçue pour l’offre « Développeur·se Full-stack ». Ouvrir dans TalentFlow : ${web}/app/jobs/${fullstackId}`, days: 3, status: 'failed', errorCode: 'channel_not_found' },
        { event: 'application_received', key: `application:${apps['Léa Fontaine']!.applicationId}`, text: `Nouvelle candidature reçue pour l’offre « Développeur·se Full-stack ». Ouvrir dans TalentFlow : ${web}/app/jobs/${fullstackId}`, days: 2, status: 'sent' },
        { event: 'scorecard_overdue', key: `scorecard_overdue:${julienInterview}`, text: `Une évaluation est attendue depuis plus de 24 h pour l’offre « Développeur·se Full-stack ». Ouvrir l’entretien : ${web}/app/interviews/${julienInterview}`, days: 1, status: 'sent' },
      ];
      for (const d of deliveries) {
        const at = new Date(daysAgo(d.days).getTime() + 60_000);
        await tx.insert(slackDeliveries).values({
          id: newId(),
          tenantId,
          connectionId: slackConn,
          event: d.event,
          dedupeKey: d.key,
          channelId: 'C-RECRUTEMENT',
          text: d.text,
          status: d.status,
          attempts: 1,
          errorCode: d.errorCode ?? null,
          externalId: d.status === 'sent' ? `sim-${at.getTime()}` : null,
          createdAt: at,
          sentAt: d.status === 'sent' ? at : null,
        });
      }
      await audit('integration.test_sent', 'integration_connection', slackConn, admin, daysAgo(25), { provider: 'slack' });

      // ——— Lot 5 : propositions d'embauche ———
      const day = (offset: number) => utcToZonedParts(new Date(Date.now() + offset * DAY).toISOString(), TZ).date;
      const [org] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
      type Terms = Parameters<typeof buildOfferPdf>[1];
      const proposal = async (o: {
        candidate: string;
        versions: { terms: Terms; days: number; by: string; changes?: string[] }[];
        events: { type: string; days: number; by: string | null; version: number; comment?: string }[];
        status: 'draft' | 'pending_approval' | 'approved' | 'sent' | 'accepted' | 'declined' | 'withdrawn' | 'expired';
        approvedBy?: string;
      }) => {
        const a = apps[o.candidate]!;
        const [cand] = await tx.select({ first: candidates.firstName, last: candidates.lastName }).from(candidates).where(eq(candidates.id, a.candidateId));
        const [jobRow] = await tx.select({ title: jobs.title, location: jobs.location }).from(jobs).where(eq(jobs.id, jobInfo[a.job]!.id));
        const id = newId();
        const first = o.versions[0]!;
        const at = (e: string) => {
          const ev = o.events.find((x) => x.type === e);
          return ev ? daysAgo(ev.days) : null;
        };
        await tx.insert(offers).values({
          id,
          tenantId,
          applicationId: a.applicationId,
          jobId: jobInfo[a.job]!.id,
          candidateId: a.candidateId,
          status: o.status,
          currentVersion: o.versions.length,
          version: o.events.length,
          approvedBy: o.approvedBy ?? null,
          approvedAt: o.approvedBy ? at('approved') : null,
          sentAt: at('sent'),
          sentChannel: at('sent') ? (a.job === 'data' ? 'hand' : 'email') : null,
          sentVersion: at('sent') ? o.versions.length : null,
          decidedAt: at('accepted') ?? at('declined'),
          createdBy: first.by,
          createdAt: daysAgo(first.days),
          updatedAt: daysAgo(Math.min(...o.events.map((e) => e.days))),
        });
        for (const [i, v] of o.versions.entries()) {
          const pdf = buildOfferPdf({ org: org!.name, first: cand!.first, last: cand!.last, jobTitle: jobRow!.title, jobLocation: jobRow!.location }, v.terms, i + 1, daysAgo(v.days));
          const { key, checksum } = await files.put(tenantId, pdf);
          await tx.insert(offerVersions).values({
            id: newId(),
            tenantId,
            offerId: id,
            number: i + 1,
            terms: v.terms as unknown as Record<string, unknown>,
            changes: v.changes ?? [],
            documentKey: key,
            documentChecksum: checksum,
            createdBy: v.by,
            createdAt: daysAgo(v.days),
          });
        }
        for (const [i, e] of o.events.entries()) {
          await tx.insert(offerEvents).values({ id: newId(), tenantId, offerId: id, type: e.type, version: e.version, actorId: e.by, comment: e.comment ?? null, createdAt: new Date(daysAgo(e.days).getTime() + i * 60_000) });
          const action = e.type === 'revised' ? 'offer.updated' : e.type === 'created' ? 'offer.created' : `offer.${e.type}`;
          await audit(action, 'offer', id, e.by, daysAgo(e.days), { version: e.version, applicationId: a.applicationId });
        }
        return id;
      };

      // Adam (stage Data, clôturé) : proposition acceptée, remise en main propre.
      await proposal({
        candidate: 'Adam Leroy',
        status: 'accepted',
        approvedBy: admin,
        versions: [{ by: recruiter, days: 70, terms: { salaryAmount: 1300, currency: 'EUR', salaryPeriod: 'monthly', variableAmount: null, contractType: 'internship', startDate: day(-62), validUntil: day(-66), location: null, benefits: 'Tickets restaurant\nTélétravail 1 jour par semaine', note: null } }],
        events: [
          { type: 'created', days: 70, by: recruiter, version: 1 },
          { type: 'submitted', days: 70, by: recruiter, version: 1 },
          { type: 'approved', days: 69, by: admin, version: 1 },
          { type: 'sent', days: 68, by: recruiter, version: 1 },
          { type: 'accepted', days: 66, by: recruiter, version: 1, comment: 'Réponse par téléphone, confirmée par email.' },
        ],
      });

      // Émilie (Full-stack) : v1 revue à la demande de Julie, v2 validée puis envoyée : réponse à enregistrer.
      const emilieTerms = { salaryAmount: 54000, currency: 'EUR', salaryPeriod: 'yearly' as const, variableAmount: 4000, contractType: 'cdi' as const, startDate: day(40), validUntil: day(5), location: 'Lyon (hybride, 2 jours sur site)', benefits: 'Tickets restaurant\nMutuelle prise en charge à 60 %\nBudget formation 1 500 € par an', note: 'Haut de fourchette validé avec la direction.' };
      const emilieOffer = await proposal({
        candidate: 'Émilie Chevalier',
        status: 'sent',
        approvedBy: hm,
        versions: [
          { by: recruiter, days: 6, terms: emilieTerms },
          { by: recruiter, days: 4, terms: { ...emilieTerms, salaryAmount: 56000 }, changes: ['Rémunération'] },
        ],
        events: [
          { type: 'created', days: 6, by: recruiter, version: 1 },
          { type: 'submitted', days: 6, by: recruiter, version: 1 },
          { type: 'changes_requested', days: 5, by: hm, version: 1, comment: 'Aligner le fixe sur la grille senior : 56 k€.' },
          { type: 'revised', days: 4, by: recruiter, version: 2 },
          { type: 'submitted', days: 4, by: recruiter, version: 2 },
          { type: 'approved', days: 3, by: hm, version: 2 },
          { type: 'sent', days: 2, by: recruiter, version: 2 },
        ],
      });
      await notify(recruiter, 'offer.approved', 'Proposition validée : Développeur·se Full-stack', `/app/applications/${apps['Émilie Chevalier']!.applicationId}?tab=offer`, 3, { body: 'Vous pouvez l’envoyer au candidat.', read: true, dedupeKey: `offer-decision:${emilieOffer}:seed` });

      // Élodie (Product Designer, sans Hiring Manager) : proposition à valider par Sophie (Admin).
      const elodieOffer = await proposal({
        candidate: 'Élodie Garnier',
        status: 'pending_approval',
        versions: [{ by: recruiter, days: 1, terms: { salaryAmount: 48000, currency: 'EUR', salaryPeriod: 'yearly', variableAmount: null, contractType: 'cdi', startDate: day(60), validUntil: day(10), location: null, benefits: 'Tickets restaurant\nMutuelle prise en charge à 60 %', note: 'Dans la fourchette annoncée (42-50 k€).' } }],
        events: [
          { type: 'created', days: 1, by: recruiter, version: 1 },
          { type: 'submitted', days: 1, by: recruiter, version: 1 },
        ],
      });
      await notify(admin, 'offer.approval_requested', 'Proposition d’embauche à valider : Product Designer', `/app/applications/${apps['Élodie Garnier']!.applicationId}?tab=offer`, 1, {
        body: 'Les conditions sont consultables depuis la candidature.',
        dedupeKey: `offer-approval:${elodieOffer}:1:${admin}`,
      });
    });

    console.log('Espace de démo créé : Lumen Studio (slug « demo »)\n');
    console.log(`Mot de passe commun : ${DEMO_PASSWORD}`);
    for (const a of ACCOUNTS) console.log(`  ${a.role.padEnd(15)} ${a.email}`);
    console.log('\nPage carrière publique : http://localhost:3000/careers/demo');
    console.log('Copilot IA : activé (fournisseur simulé, aucun appel externe)');
    console.log('Intégrations : agendas et Slack simulés (Paramètres → Intégrations)');
  } finally {
    await pool.end();
  }
}

function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return h;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
