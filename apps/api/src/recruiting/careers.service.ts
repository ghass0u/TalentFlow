import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { DIFFUSION_CHANNEL_INFO, DIFFUSION_CHANNELS, type CareersPageDto, type PublicApplicationInput, type PublicJobDto, type PublicJobSummaryDto } from '@talentflow/shared';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { Errors, AppError } from '../common/errors';
import { newId } from '../common/ids';
import { DbService } from '../db/db.service';
import { applications, candidatePrivacyRecords, candidates, idempotencyKeys, jobs, sources, tenants } from '../db/schema';
import type { UploadedFile } from '../files/file-validation';
import { OutboxService } from '../outbox/outbox.service';
import { ApplicationFactory } from './application-factory';
import { PrivacyService } from '../governance/privacy.service';
import { DocumentsService } from './documents.service';

const toPublicSummary = (j: typeof jobs.$inferSelect): PublicJobSummaryDto => ({
  slug: j.publicSlug!,
  title: j.title,
  department: j.department,
  location: j.location,
  workplaceType: j.workplaceType,
  employmentType: j.employmentType,
  publishedAt: j.publishedAt?.toISOString() ?? null,
});

/**
 * Page carrière et dépôt public (US-02.2, US-03.1). Aucune session : le tenant
 * est déduit du slug, retrouvé par la connexion système, puis toutes les
 * écritures passent par la connexion soumise à la RLS de ce tenant.
 */
@Injectable()
export class CareersService {
  constructor(
    private readonly db: DbService,
    private readonly documents: DocumentsService,
    private readonly applicationFactory: ApplicationFactory,
    private readonly outbox: OutboxService,
    private readonly privacy: PrivacyService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async careersPage(tenantSlug: string): Promise<CareersPageDto> {
    const [tenant] = await this.db.system.select().from(tenants).where(eq(tenants.slug, tenantSlug));
    if (!tenant) throw Errors.notFound();
    return this.db.withTenant(tenant.id, async (tx) => {
      const rows = await tx.select().from(jobs).where(eq(jobs.status, 'open')).orderBy(desc(jobs.publishedAt));
      return { organizationName: tenant.name, jobs: rows.map(toPublicSummary) };
    });
  }

  async job(tenantSlug: string, publicSlug: string): Promise<PublicJobDto> {
    const { tenant, job } = await this.resolve(tenantSlug, publicSlug);
    const notice = await this.db.withTenant(tenant.id, (tx) => this.privacy.currentNotice(tx, tenant.id, tenant.name));
    return {
      ...toPublicSummary(job),
      description: job.description,
      // Transparence salariale : la fourchette saisie est affichée aux candidats.
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      currency: job.currency,
      salaryPeriod: job.salaryPeriod,
      organizationName: tenant.name,
      acceptingApplications: job.status === 'open',
      privacyNotice: { version: notice.reference, text: notice.body },
    };
  }

  async apply(
    tenantSlug: string,
    publicSlug: string,
    input: PublicApplicationInput,
    file: UploadedFile | undefined,
    idempotencyKey: string | undefined,
  ): Promise<void> {
    // Champ piège rempli : réponse identique à un succès, rien n'est enregistré.
    if (input.website) return;

    const { tenant, job } = await this.resolve(tenantSlug, publicSlug);
    if (job.status !== 'open') {
      throw new AppError(409, 'JOB_NOT_ACCEPTING', 'Cette offre n’accepte plus de candidatures.');
    }
    const cv = await this.documents.prepare(file);

    await this.db.withTenant(tenant.id, async (tx) => {
      const notice = await this.privacy.currentNotice(tx, tenant.id, tenant.name);
      // La relecture verrouillée garantit le refus si l'offre vient d'être fermée (onglet resté ouvert).
      const [fresh] = await tx.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, job.id)).for('share');
      if (fresh?.status !== 'open') throw new AppError(409, 'JOB_NOT_ACCEPTING', 'Cette offre n’accepte plus de candidatures.');

      if (idempotencyKey) {
        const inserted = await tx
          .insert(idempotencyKeys)
          .values({ tenantId: tenant.id, scope: `public-apply:${job.id}`, key: idempotencyKey })
          .onConflictDoNothing()
          .returning();
        if (inserted.length === 0) return; // double soumission : déjà traitée
      }

      // Lien de diffusion suivi (Lot 4) : le canal fixe la source ; un canal inconnu est ignoré.
      const channel = DIFFUSION_CHANNELS.find((c) => c === input.channel);
      const sourceKey = channel ? DIFFUSION_CHANNEL_INFO[channel].sourceKey : 'careers_page';
      const [source] =
        (await tx.select({ id: sources.id }).from(sources).where(and(eq(sources.key, sourceKey), eq(sources.isActive, true)))) ??
        [];
      const [fallback] = source ? [source] : await tx.select({ id: sources.id }).from(sources).where(eq(sources.key, 'careers_page'));

      // Même email = même personne dans le tenant. Le profil existant est relié,
      // mais jamais modifié par un formulaire public (pas d'écrasement par un tiers).
      const [existing] = await tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(and(eq(candidates.email, input.email), isNull(candidates.mergedIntoId)));
      let candidateId = existing?.id;
      if (!candidateId) {
        candidateId = newId();
        await tx.insert(candidates).values({
          id: candidateId,
          tenantId: tenant.id,
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone ?? null,
          linkedinUrl: input.linkedinUrl ?? null,
        });
      } else {
        const [active] = await tx
          .select({ id: applications.id })
          .from(applications)
          .where(
            and(eq(applications.candidateId, candidateId), eq(applications.jobId, job.id), inArray(applications.status, ['active'])),
          );
        // Déjà candidat·e sur cette offre : succès silencieux, sans doublon ni information divulguée.
        if (active) return;
        // Nouvelle candidature d'un dossier archivé : le profil revient en base active ;
        // les anciennes candidatures restent archivées.
        await tx.update(candidates).set({ archivedAt: null, updatedAt: new Date() }).where(eq(candidates.id, candidateId));
      }

      const applicationId = await this.applicationFactory.create(tx, {
        tenantId: tenant.id,
        candidateId,
        jobId: job.id,
        sourceId: fallback?.id ?? null,
        ownerId: job.ownerId,
        actorId: null,
      });
      await this.documents.attach(tx, { tenantId: tenant.id, candidateId, applicationId, uploadedBy: null, file: cv });
      await tx.insert(candidatePrivacyRecords).values({
        id: newId(),
        tenantId: tenant.id,
        candidateId,
        applicationId,
        collectionSource: 'careers_page',
        infoStatus: 'informed',
        noticeVersion: notice.reference,
        noticeAt: new Date(),
        poolConsent: input.poolConsent ?? false,
      });
      await this.outbox.enqueue(tx, tenant.id, {
        type: 'email.application_received',
        payload: { to: input.email, firstName: input.firstName, jobTitle: job.title, organizationName: tenant.name },
      });
    });
  }

  /** Flux des offres publiées (export simple pour les job boards, PRD §5.5 LinkedIn). */
  async feed(tenantSlug: string): Promise<string> {
    const [tenant] = await this.db.system.select().from(tenants).where(eq(tenants.slug, tenantSlug));
    if (!tenant) throw Errors.notFound();
    const rows = await this.db.withTenant(tenant.id, (tx) => tx.select().from(jobs).where(eq(jobs.status, 'open')).orderBy(desc(jobs.publishedAt)));
    const x = (v: string | null | undefined) =>
      (v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const base = `${this.config.WEB_ORIGIN}/careers/${tenant.slug}`;
    const items = rows.map(
      (j) => `  <job>
    <id>${x(j.id)}</id>
    <title>${x(j.title)}</title>
    <company>${x(tenant.name)}</company>
    <location>${x(j.location)}</location>
    <employmentType>${x(j.employmentType)}</employmentType>
    <url>${x(`${base}/${j.publicSlug}?canal=job_board`)}</url>
    <publishedAt>${x(j.publishedAt?.toISOString())}</publishedAt>
    <description>${x(j.description)}</description>
  </job>`,
    );
    return `<?xml version="1.0" encoding="UTF-8"?>\n<jobs organization="${x(tenant.name)}">\n${items.join('\n')}\n</jobs>\n`;
  }

  private async resolve(tenantSlug: string, publicSlug: string) {
    const [row] = await this.db.system
      .select({ tenant: tenants, job: jobs })
      .from(jobs)
      .innerJoin(tenants, eq(tenants.id, jobs.tenantId))
      .where(and(eq(tenants.slug, tenantSlug), eq(jobs.publicSlug, publicSlug)));
    // Un brouillon n'a jamais été publié : il n'existe pas pour le public.
    if (!row || row.job.status === 'draft') throw Errors.notFound();
    return row;
  }
}
