import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/errors';
import { newId } from '../common/ids';
import { isUniqueViolation, type Tx } from '../db/db.service';
import { applicationStageHistory, applications, jobStages } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';

export interface NewApplication {
  tenantId: string;
  candidateId: string;
  jobId: string;
  sourceId: string | null;
  ownerId: string | null;
  /** null pour une candidature déposée par la personne elle-même. */
  actorId: string | null;
  requestId?: string | null;
}

export const applicationExists = () =>
  new AppError(409, 'APPLICATION_EXISTS', 'Cette personne a déjà une candidature en cours sur cette offre.');

/** Crée une candidature à la première étape du pipeline, avec historique, événement et audit. */
@Injectable()
export class ApplicationFactory {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async create(tx: Tx, input: NewApplication): Promise<string> {
    const [firstStage] = await tx
      .select({ id: jobStages.id })
      .from(jobStages)
      .where(and(eq(jobStages.jobId, input.jobId), eq(jobStages.isActive, true), eq(jobStages.category, 'new')))
      .orderBy(asc(jobStages.position))
      .limit(1);
    if (!firstStage) throw new AppError(409, 'PIPELINE_INVALID', 'Le pipeline de cette offre n’a pas d’étape d’entrée.');

    const id = newId();
    const now = new Date();
    try {
      // Savepoint : une violation d'unicité ne doit pas invalider la transaction appelante.
      await tx.transaction(async (sp) => {
        await sp.insert(applications).values({
          id,
          tenantId: input.tenantId,
          candidateId: input.candidateId,
          jobId: input.jobId,
          currentStageId: firstStage.id,
          sourceId: input.sourceId,
          ownerId: input.ownerId,
          appliedAt: now,
          stageEnteredAt: now,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'applications_active_uq')) throw applicationExists();
      throw err;
    }

    await tx.insert(applicationStageHistory).values({
      id: newId(),
      tenantId: input.tenantId,
      applicationId: id,
      fromStageId: null,
      toStageId: firstStage.id,
      actorId: input.actorId,
      changedAt: now,
    });
    await this.audit.record(tx, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      action: 'application.created',
      resourceType: 'application',
      resourceId: id,
      metadata: { jobId: input.jobId, candidateId: input.candidateId },
      requestId: input.requestId,
    });
    await this.outbox.enqueue(tx, input.tenantId, {
      type: 'event.application_created',
      payload: { applicationId: id, jobId: input.jobId, candidateId: input.candidateId },
    });
    return id;
  }
}
