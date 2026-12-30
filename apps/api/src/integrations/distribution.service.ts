import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DIFFUSION_CHANNEL_INFO, DIFFUSION_CHANNELS, type JobDistributionDto } from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { applications, sources, tenants } from '../db/schema';
import { RecruitingAccess } from '../recruiting/access';

/**
 * Diffusion des offres sans API partenaire (PRD §5.5, LinkedIn) : liens suivis
 * par canal, qui fixent la source à la candidature, et flux des offres publiées.
 */
@Injectable()
export class DistributionService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async forJob(auth: AuthContext, jobId: string): Promise<JobDistributionDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const job = await this.access.getJob(tx, auth, jobId);
      const [tenant] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, auth.tenantId));
      const counts = await tx
        .select({ key: sources.key, n: sql<number>`count(*)::int` })
        .from(applications)
        .innerJoin(sources, eq(sources.id, applications.sourceId))
        .where(and(eq(applications.jobId, job.id), isNull(applications.archivedAt)))
        .groupBy(sources.key);
      const count = (key: string) => counts.find((c) => c.key === key)?.n ?? 0;
      const base = `${this.config.WEB_ORIGIN}/careers/${tenant!.slug}/${job.publicSlug}`;
      return {
        published: job.status === 'open' && Boolean(job.publicSlug),
        feedUrl: `${this.config.WEB_ORIGIN}/api/v1/public/careers/${tenant!.slug}/jobs.xml`,
        links: [
          { channel: 'direct' as const, label: 'Lien direct (page carrière)', url: base, hint: 'Lien par défaut, sans canal particulier.', applications: count('careers_page') },
          ...DIFFUSION_CHANNELS.map((c) => ({
            channel: c,
            label: DIFFUSION_CHANNEL_INFO[c].label,
            url: `${base}?canal=${c}`,
            hint: DIFFUSION_CHANNEL_INFO[c].hint,
            applications: count(DIFFUSION_CHANNEL_INFO[c].sourceKey),
          })),
        ],
      };
    });
  }
}
