import { Injectable } from '@nestjs/common';
import { newId } from '../common/ids';
import type { DbExecutor } from '../db/db.service';
import { auditEvents } from '../db/schema';

export type AuditAction =
  | 'tenant.created'
  | 'tenant.settings_updated'
  | 'member.invited'
  | 'member.invitation_resent'
  | 'member.invitation_revoked'
  | 'member.activated'
  | 'member.role_changed'
  | 'member.disabled'
  | 'member.enabled'
  | 'permission.denied'
  | 'job.created'
  | 'job.updated'
  | 'job.published'
  | 'job.paused'
  | 'job.reopened'
  | 'job.closed'
  | 'job.closure_reverted'
  | 'offer.created'
  | 'offer.updated'
  | 'offer.submitted'
  | 'offer.approved'
  | 'offer.changes_requested'
  | 'offer.sent'
  | 'offer.accepted'
  | 'offer.declined'
  | 'offer.withdrawn'
  | 'offer.expired'
  | 'offer.document_downloaded'
  | 'candidate.created'
  | 'candidate.updated'
  | 'candidate.merged'
  | 'application.created'
  | 'document.uploaded'
  | 'document.rejected'
  | 'document.downloaded'
  | 'job.team_member_added'
  | 'job.team_member_removed'
  | 'scorecard_template.updated'
  | 'interview.scheduled'
  | 'interview.rescheduled'
  | 'interview.cancelled'
  | 'scorecard.submitted'
  | 'scorecard.reopened'
  | 'comment.created'
  | 'comment.updated'
  | 'comment.deleted'
  | 'email_template.created'
  | 'email_template.updated'
  | 'email.queued'
  | 'export.generated'
  | 'export.downloaded'
  | 'automation_rule.created'
  | 'automation_rule.updated'
  | 'automation_rule.activated'
  | 'automation_rule.deactivated'
  | 'reminder_settings.updated'
  | 'privacy_notice.published'
  | 'privacy_settings.updated'
  | 'privacy.candidate_informed'
  | 'privacy.legal_hold_set'
  | 'privacy.legal_hold_released'
  | 'privacy.request.created'
  | 'privacy.request.verified'
  | 'privacy.request.completed'
  | 'privacy.request.rejected'
  | 'ai.settings.updated'
  | 'ai.notice.published'
  | 'ai.screening.requested'
  | 'ai.screening.completed'
  | 'ai.screening.failed'
  | 'ai.output.blocked'
  | 'integration.connected'
  | 'integration.disconnected'
  | 'integration.settings_updated'
  | 'integration.expired'
  | 'integration.test_sent'
  | 'ai.review.recorded'
  | 'ai.review.completed'
  | 'ai.guide.generated'
  | 'ai.guide.updated'
  | 'ai.guide.shared'
  | 'ai.rejection.drafted'
  | 'ai.rejection.reason_changed'
  | 'ai.rejection.updated'
  | 'ai.rejection.approved'
  | 'ai.rejection.sent'
  | 'ai.rejection.discarded'
  | 'privacy.access_export'
  | 'candidate.anonymized'
  | 'retention.job.executed'
  | 'retention.task.dismissed'
  | 'archive.accessed';

export interface AuditEntry {
  tenantId: string;
  actorId: string | null;
  action: AuditAction;
  resourceType: string;
  resourceId?: string | null;
  /** Pas d'email complet, de token, de CV ni de note (PRD §5.3). */
  metadata?: Record<string, unknown>;
  requestId?: string | null;
}

/**
 * Écrit dans le journal immuable. Doit être appelé avec la transaction de la
 * mutation métier pour que l'audit et la mutation soient atomiques.
 */
@Injectable()
export class AuditService {
  async record(db: DbExecutor, entry: AuditEntry): Promise<void> {
    await db.insert(auditEvents).values({
      id: newId(),
      tenantId: entry.tenantId,
      actorId: entry.actorId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId ?? null,
      metadata: entry.metadata ?? {},
      requestId: entry.requestId ?? null,
    });
  }
}
