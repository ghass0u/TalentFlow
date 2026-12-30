import { Injectable } from '@nestjs/common';
import { newId } from '../common/ids';
import type { DbExecutor } from '../db/db.service';
import { outboxEvents } from '../db/schema';

export type OutboxMessage =
  | { type: 'email.signup_confirmation'; payload: { to: string; name: string; token: string } }
  | { type: 'email.account_exists'; payload: { to: string } }
  | {
      type: 'email.invitation';
      payload: { to: string; organizationName: string; inviterName: string; role: string; token: string };
    }
  | { type: 'email.application_received'; payload: { to: string; firstName: string; jobTitle: string; organizationName: string } }
  | {
      type: 'email.interview';
      payload: {
        to: string;
        name: string;
        change: 'scheduled' | 'rescheduled' | 'cancelled';
        interviewId: string;
        sequence: number;
        startAt: string;
        endAt: string;
        timezone: string;
        kind: string;
        jobTitle: string;
        candidateName: string;
        location: string | null;
        meetingUrl: string | null;
        reason?: string | null;
        organizerName: string;
        /** Agenda synchronisé par TalentFlow : pas de pièce jointe .ics (évite le doublon). */
        calendarSynced?: string | null;
      };
    }
  | { type: 'email.team_assignment'; payload: { to: string; name: string; jobTitle: string; jobId: string; addedBy: string } }
  /** Email à un candidat : le contenu reste dans `communications`, seul l'identifiant transite. */
  | { type: 'email.candidate_message'; payload: { communicationId: string } }
  /** Événements métier (PRD §1.6) : consommés par les automatisations (Lot 3). */
  | { type: 'event.application_created'; payload: { applicationId: string; jobId: string; candidateId: string } }
  | {
      type: 'event.application_stage_changed';
      payload: { applicationId: string; jobId: string; fromStageId: string | null; toStageId: string };
    }
  | { type: 'event.interview_scheduled' | 'event.interview_rescheduled' | 'event.interview_cancelled'; payload: { interviewId: string; applicationId: string } }
  | { type: 'event.scorecard_submitted'; payload: { scorecardId: string; interviewId: string; applicationId: string } }
  /** Lot 3 — tâches internes. */
  | { type: 'automation.execute'; payload: { runId: string } }
  | { type: 'export.generate'; payload: { exportId: string } }
  /** Suppression de fichiers après effacement RGPD (hors transaction : effet externe). */
  | { type: 'storage.delete'; payload: { keys: string[] } }
  | { type: 'ai.screen'; payload: { runId: string } }
  | { type: 'document.extract'; payload: { documentId: string } }
  /** Lot 4 — connecteurs (traités hors transaction métier). */
  | { type: 'calendar.sync'; payload: { interviewId: string; userId?: string } }
  | { type: 'calendar.backfill'; payload: { userId: string } }
  | { type: 'slack.deliver'; payload: { deliveryId: string } }
  | {
      type: 'email.scorecard_reminder';
      payload: { to: string; name: string; candidateName: string; jobTitle: string; interviewId: string; startAt: string; timezone: string };
    }
  | { type: 'email.notification'; payload: { to: string; name: string; title: string; body: string | null; link: string | null } }
  | { type: 'email.privacy_notice'; payload: { to: string; firstName: string; organizationName: string; notice: string } };

/** Message prêt à envoyer à un candidat, résolu depuis `communications` par le processeur. */
export interface CandidateEmail {
  type: 'email.candidate_message.resolved';
  payload: { to: string; subject: string; body: string; communicationId: string; replyTo: string | null };
}

/** Champs effacés du payload une fois le message traité (jetons, adresses). */
export const REDACTED_FIELDS = ['token', 'to', 'firstName', 'name', 'candidateName'] as const;

/**
 * Outbox transactionnel (PRD §1.6, NFR-07) : l'événement est enregistré dans la
 * même transaction que la mutation, puis traité de façon asynchrone. Aucune
 * notification n'est perdue si le processus s'arrête entre les deux.
 */
@Injectable()
export class OutboxService {
  async enqueue(db: DbExecutor, tenantId: string | null, message: OutboxMessage, opts: { availableAt?: Date } = {}): Promise<string> {
    const id = newId();
    await db.insert(outboxEvents).values({
      id,
      tenantId,
      type: message.type,
      payload: message.payload,
      ...(opts.availableAt ? { availableAt: opts.availableAt } : {}),
    });
    return id;
  }
}
