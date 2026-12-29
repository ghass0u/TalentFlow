import { Body, Controller, Get, Patch } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { updateTenantSchema, type TenantDto, type UpdateTenantInput } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import { Auth, RequestId, RequirePermission } from '../auth/decorators';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import { ZodPipe } from '../common/zod.pipe';
import { DbService } from '../db/db.service';
import { tenants } from '../db/schema';

const toDto = (t: typeof tenants.$inferSelect): TenantDto => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
  locale: t.locale as TenantDto['locale'],
  timezone: t.timezone,
});

/** Paramètres de l'organisation courante (US-01.1, 3e critère). */
@Controller('v1/tenant')
export class TenantController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission('tenant.settings.read')
  async get(@Auth() auth: AuthContext): Promise<TenantDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      // La RLS limite déjà au tenant courant ; le filtre explicite documente l'intention.
      const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, auth.tenantId));
      if (!tenant) throw Errors.notFound();
      return toDto(tenant);
    });
  }

  @Patch()
  @RequirePermission('tenant.settings.update')
  async update(
    @Auth() auth: AuthContext,
    @Body(new ZodPipe(updateTenantSchema)) body: UpdateTenantInput,
    @RequestId() requestId: string | null,
  ): Promise<TenantDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [tenant] = await tx
        .update(tenants)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(tenants.id, auth.tenantId))
        .returning();
      if (!tenant) throw Errors.notFound();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'tenant.settings_updated',
        resourceType: 'tenant',
        resourceId: auth.tenantId,
        metadata: { fields: Object.keys(body) },
        requestId,
      });
      return toDto(tenant);
    });
  }
}
