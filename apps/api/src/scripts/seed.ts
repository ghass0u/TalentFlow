/**
 * Données de démonstration : un espace complet pour tester sans s'inscrire.
 *
 *   pnpm db:seed     (base vide ou sans espace « demo »)
 *   pnpm db:fresh    (réinitialise la base puis lance le seed)
 *
 * Utilise la connexion propriétaire. Les identifiants sont repris par les
 * boutons de connexion rapide de la page /login en développement.
 */
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Pool } from 'pg';
import { utcToZonedParts, zonedTimeToUtc, type InterviewKind, type Recommendation, type ScoreLevel, type StageCategory } from '@talentflow/shared';
import { createDefaultEmailTemplates, createDefaultScorecard } from '../collaboration/defaults';
import { hashPassword } from '../common/crypto';
import { newId } from '../common/ids';
import { loadLocalEnv } from '../config/local-env';
import * as schema from '../db/schema';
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
  C('Léa', 'Fontaine', 'Développeuse full-stack chez Maison Cadre', 'Lyon', 'fullstack', 'careers_page', 2),
  C('Hugo', 'Lambert', 'Développeur React', 'Villeurbanne', 'fullstack', 'careers_page', 3),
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

/** PDF d'une page avec quelques lignes de texte (Helvetica), pour des CV lisibles en démo. */
function makePdf(lines: string[]): Buffer {
  const esc = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\x20-\x7e]/g, ' ')
      .replace(/[\\()]/g, (c) => `\\${c}`);
  const text = lines.map((l, i) => `BT /F1 ${i === 0 ? 20 : 12} Tf 72 ${760 - i * 26} Td (${esc(l)}) Tj ET`).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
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
          closeReason: j.status === 'closed' ? 'Stagiaire recruté' : null,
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
        jobInfo[j.key] = { id, stages, templateId: await createDefaultScorecard(tx, tenantId, id, recruiter) };
        await audit('job.created', 'job', id, recruiter, opened);
        if (published) await audit('job.published', 'job', id, recruiter, opened);
      }

      // Candidats, candidatures, historique, CV
      const apps: Record<string, { applicationId: string; candidateId: string; job: string; email: string | null; first: string }> = {};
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
          const pdf = makePdf([
            `${c.first} ${c.last}`,
            c.headline,
            `${c.city}, France`,
            '',
            'CV de démonstration généré par TalentFlow.',
            'Expérience, formation et compétences fictives.',
          ]);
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
      await planInterview({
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
      await planInterview({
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
      const email = async (candidate: string, template: string | null, subject: string, body: string, days: number, status: 'sent' | 'failed' = 'sent') => {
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
          providerId: status === 'sent' ? `demo-${id.slice(-8)}` : null,
          errorCode: status === 'failed' ? 'PROVIDER_ERROR' : null,
          sentAt: status === 'sent' ? at : null,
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
      );
      await email(
        'Antoine Blanc',
        'Réponse après étude du dossier',
        'Votre candidature au poste Développeur·se Full-stack',
        'Bonjour Antoine,\n\nMerci pour l’intérêt porté à Lumen Studio. Après étude de votre dossier, nous ne donnerons pas suite pour ce poste.\n\nBien cordialement,\nKarim Haddad\nLumen Studio',
        8,
      );
      await email(
        'Chloé Roux',
        'Demande d’informations complémentaires',
        'Quelques précisions sur votre candidature',
        'Bonjour Chloé,\n\nPourriez-vous nous indiquer vos disponibilités et votre préavis ?\n\nBien cordialement,\nKarim Haddad\nLumen Studio',
        5,
        'failed',
      );
    });

    console.log('Espace de démo créé : Lumen Studio (slug « demo »)\n');
    console.log(`Mot de passe commun : ${DEMO_PASSWORD}`);
    for (const a of ACCOUNTS) console.log(`  ${a.role.padEnd(15)} ${a.email}`);
    console.log('\nPage carrière publique : http://localhost:3000/careers/demo');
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
