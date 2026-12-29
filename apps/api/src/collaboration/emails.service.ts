import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import {
  formatInZone,
  INTERVIEW_KIND_LABELS,
  renderTemplate,
  type CommunicationDto,
  type ComposeEmailInput,
  type EmailPreviewDto,
  type EmailTemplateDto,
  type EmailTemplateInput,
  type TemplateVariable,
} from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { candidates, communications, emailTemplates, idempotencyKeys, interviews, tenants, users } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { RecruitingAccess } from '../recruiting/access';
import { ensureEmailTemplates } from './defaults';

/** Limite d'envoi par membre (US-08.1 « limitation d'envoi »). */
export const EMAIL_RATE_LIMIT = { max: 60, windowMinutes: 60 };

type CommunicationRow = typeof communications.$inferSelect;

export function toCommunicationDto(c: CommunicationRow, senderName: string | null, withRecipient: boolean): CommunicationDto {
  return {
    id: c.id,
    subject: c.subject,
    body: c.body,
    ...(withRecipient ? { recipient: c.recipient } : {}),
    status: c.status,
    sentAt: c.sentAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    sender: c.createdBy ? { id: c.createdBy, name: senderName ?? '—' } : null,
  };
}

/** Modèles d'email et envoi depuis une candidature (US-08.1). */
@Injectable()
export class EmailsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  // ─── Modèles ────────────────────────────────────────────────────────────────

  async listTemplates(auth: AuthContext): Promise<EmailTemplateDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await ensureEmailTemplates(tx, auth.tenantId);
      const rows = await tx.select().from(emailTemplates).orderBy(asc(emailTemplates.name));
      return rows.map((t) => this.templateDto(t));
    });
  }

  async createTemplate(auth: AuthContext, input: EmailTemplateInput, requestId: string | null): Promise<EmailTemplateDto> {
    this.assertKnownVariables(input.subject, input.body);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [row] = await tx.insert(emailTemplates).values({ id: newId(), tenantId: auth.tenantId, createdBy: auth.userId, ...input }).returning();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'email_template.created',
        resourceType: 'email_template',
        resourceId: row!.id,
        requestId,
      });
      return this.templateDto(row!);
    });
  }

  async updateTemplate(
    auth: AuthContext,
    templateId: string,
    input: Partial<EmailTemplateInput> & { version: number },
    requestId: string | null,
  ): Promise<EmailTemplateDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [current] = await tx.select().from(emailTemplates).where(eq(emailTemplates.id, templateId)).for('update');
      if (!current) throw Errors.notFound();
      if (current.version !== input.version) throw Errors.conflict({ version: current.version });
      const { version: _v, ...changes } = input;
      this.assertKnownVariables(changes.subject ?? current.subject, changes.body ?? current.body);
      const [row] = await tx
        .update(emailTemplates)
        .set({ ...changes, version: current.version + 1, updatedAt: new Date() })
        .where(eq(emailTemplates.id, templateId))
        .returning();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'email_template.updated',
        resourceType: 'email_template',
        resourceId: templateId,
        metadata: { fields: Object.keys(changes) },
        requestId,
      });
      return this.templateDto(row!);
    });
  }

  // ─── Envoi ──────────────────────────────────────────────────────────────────

  async preview(auth: AuthContext, applicationId: string, input: ComposeEmailInput): Promise<EmailPreviewDto> {
    return this.db.withTenant(auth.tenantId, (tx) => this.resolve(tx, auth, applicationId, input));
  }

  async send(
    auth: AuthContext,
    applicationId: string,
    input: ComposeEmailInput,
    idempotencyKey: string | undefined,
    requestId: string | null,
  ): Promise<CommunicationDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      if (idempotencyKey) {
        const [existing] = await tx
          .select({ id: idempotencyKeys.resourceId })
          .from(idempotencyKeys)
          .where(and(eq(idempotencyKeys.scope, `email:${auth.userId}`), eq(idempotencyKeys.key, idempotencyKey)));
        if (existing?.id) return this.loadCommunication(tx, existing.id);
      }
      const preview = await this.resolve(tx, auth, applicationId, input);
      if (!preview.canSend) {
        throw new AppError(422, 'EMAIL_NOT_SENDABLE', preview.blockers[0] ?? 'Envoi impossible.', undefined, {
          blockers: preview.blockers,
          unknownVariables: preview.unknownVariables,
          missingVariables: preview.missingVariables,
        });
      }
      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(communications)
        .where(and(eq(communications.createdBy, auth.userId), gt(communications.createdAt, sql`now() - ${`${EMAIL_RATE_LIMIT.windowMinutes} minutes`}::interval`)));
      if ((recent?.n ?? 0) >= EMAIL_RATE_LIMIT.max) {
        throw new AppError(429, 'RATE_LIMITED', 'Trop d’emails envoyés en peu de temps. Réessayez dans quelques minutes.');
      }

      const { application } = await this.access.getApplication(tx, auth, applicationId);
      const id = newId();
      await tx.insert(communications).values({
        id,
        tenantId: auth.tenantId,
        applicationId,
        candidateId: application.candidateId,
        templateId: input.templateId ?? null,
        recipient: preview.to!,
        subject: preview.subject,
        body: preview.body,
        createdBy: auth.userId,
      });
      if (idempotencyKey) {
        await tx.insert(idempotencyKeys).values({ tenantId: auth.tenantId, scope: `email:${auth.userId}`, key: idempotencyKey, resourceId: id });
      }
      await this.outbox.enqueue(tx, auth.tenantId, { type: 'email.candidate_message', payload: { communicationId: id } });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'email.queued',
        resourceType: 'communication',
        resourceId: id,
        metadata: { applicationId, templateId: input.templateId ?? null },
        requestId,
      });
      return this.loadCommunication(tx, id);
    });
  }

  private async resolve(tx: Tx, auth: AuthContext, applicationId: string, input: ComposeEmailInput): Promise<EmailPreviewDto> {
    const { application, job } = await this.access.getApplication(tx, auth, applicationId);
    const [ctx] = await tx
      .select({ firstName: candidates.firstName, lastName: candidates.lastName, email: candidates.email, org: tenants.name })
      .from(candidates)
      .innerJoin(tenants, eq(tenants.id, candidates.tenantId))
      .where(eq(candidates.id, application.candidateId));
    const [sender] = await tx.select({ name: users.name }).from(users).where(eq(users.id, auth.userId));
    const blockers: string[] = [];

    if (input.templateId) {
      const [template] = await tx.select().from(emailTemplates).where(eq(emailTemplates.id, input.templateId));
      if (!template) throw Errors.notFound();
      if (!template.active) blockers.push('Ce modèle est désactivé.');
    }

    const values: Partial<Record<TemplateVariable, string | null>> = {
      'candidat.prenom': ctx!.firstName,
      'candidat.nom': ctx!.lastName,
      'offre.titre': job.title,
      'organisation.nom': ctx!.org,
      'expediteur.nom': sender?.name ?? null,
    };
    if (input.interviewId) {
      const [interview] = await tx
        .select()
        .from(interviews)
        .where(and(eq(interviews.id, input.interviewId), eq(interviews.applicationId, applicationId)));
      if (!interview) throw Errors.notFound();
      if (interview.status === 'cancelled') blockers.push('Cet entretien est annulé.');
      values['entretien.date'] = formatInZone(interview.startAt.toISOString(), interview.timezone);
      values['entretien.type'] = INTERVIEW_KIND_LABELS[interview.kind].toLowerCase();
      values['entretien.lieu'] = [interview.location, interview.meetingUrl].filter(Boolean).join(' — ') || null;
    }

    const subject = renderTemplate(input.subject, values);
    const body = renderTemplate(input.body, values);
    const unknown = [...new Set([...subject.unknown, ...body.unknown])];
    const missing = [...new Set([...subject.missing, ...body.missing])];
    if (!ctx!.email) blockers.push('Ce candidat n’a pas d’adresse email.');
    if (unknown.length) blockers.push(`Variables inconnues : ${unknown.map((v) => `{{${v}}}`).join(', ')}.`);
    if (missing.length) {
      blockers.push(
        missing.some((v) => v.startsWith('entretien.')) && !input.interviewId
          ? 'Ce modèle utilise des informations d’entretien : sélectionnez un entretien.'
          : `Informations manquantes : ${missing.map((v) => `{{${v}}}`).join(', ')}.`,
      );
    }
    return {
      to: ctx!.email,
      subject: subject.text,
      body: body.text,
      unknownVariables: unknown,
      missingVariables: missing,
      canSend: blockers.length === 0,
      blockers,
    };
  }

  private assertKnownVariables(subject: string, body: string) {
    const unknown = [...new Set([...renderTemplate(subject, {}).unknown, ...renderTemplate(body, {}).unknown])];
    if (unknown.length) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
        body: [`Variables inconnues : ${unknown.map((v) => `{{${v}}}`).join(', ')}`],
      });
    }
  }

  private async loadCommunication(tx: Tx, id: string): Promise<CommunicationDto> {
    const [row] = await tx.select({ c: communications, name: users.name }).from(communications).leftJoin(users, eq(users.id, communications.createdBy)).where(eq(communications.id, id));
    return toCommunicationDto(row!.c, row!.name, true);
  }

  private templateDto(t: typeof emailTemplates.$inferSelect): EmailTemplateDto {
    return { id: t.id, name: t.name, subject: t.subject, body: t.body, active: t.active, version: t.version, updatedAt: t.updatedAt.toISOString() };
  }
}

