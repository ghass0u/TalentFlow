import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { formatInZone, type ReminderSettingsDto } from '@talentflow/shared';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { scorecardReminders, tenants } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { AutomationsService } from './automations.service';
import { NotificationsService } from './notifications.service';

const HOUR = 3_600_000;
/** Au-delà, un entretien n'est plus relancé (évite de réveiller d'anciens dossiers). */
const LOOKBACK_DAYS = 30;

function weekdayIn(date: Date, tz: string): number {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(day);
}
const isWeekend = (date: Date, tz: string) => [0, 6].includes(weekdayIn(date, tz));

/** Ajoute des heures en ne comptant, si demandé, que les heures des jours ouvrés (lundi–vendredi, fuseau du tenant). */
export function addHours(start: Date, hours: number, tz: string, businessDaysOnly: boolean): Date {
  if (!businessDaysOnly) return new Date(start.getTime() + hours * HOUR);
  let t = start.getTime();
  let left = hours;
  while (left > 0) {
    t += HOUR;
    if (!isWeekend(new Date(t), tz)) left--;
  }
  return new Date(t);
}

interface Pending extends Record<string, unknown> {
  interview_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  member_status: string | null;
  end_at: Date;
  start_at: Date;
  timezone: string;
  owner_id: string | null;
  application_id: string;
  candidate_name: string;
  job_title: string;
  count: number | null;
  last_sent_at: Date | null;
}

/**
 * Rappels d'évaluation en retard (US-10.2) : pour chaque participant n'ayant pas
 * soumis sa scorecard après l'échéance, une notification à l'évaluateur et au
 * recruteur responsable. Fréquence et nombre maximal bornés ; une scorecard
 * soumise ou un participant retiré arrête les rappels. Un évaluateur désactivé
 * est remplacé par le recruteur responsable.
 */
@Injectable()
export class RemindersService {
  constructor(
    private readonly db: DbService,
    private readonly automations: AutomationsService,
    private readonly notifications: NotificationsService,
    private readonly outbox: OutboxService,
  ) {}

  async run(now = new Date()): Promise<number> {
    const all = await this.db.system.select({ id: tenants.id, timezone: tenants.timezone }).from(tenants);
    let sent = 0;
    for (const t of all) sent += await this.db.withTenant(t.id, (tx) => this.runTenant(tx, t.id, t.timezone, now));
    return sent;
  }

  private async runTenant(tx: Tx, tenantId: string, tz: string, now: Date): Promise<number> {
    const settings: ReminderSettingsDto = await this.automations.loadReminderSettings(tx, tenantId);
    if (!settings.enabled) return 0;
    // Pas de rappel le week-end quand seuls les jours ouvrés comptent.
    if (settings.businessDaysOnly && isWeekend(now, tz)) return 0;

    const { rows } = await tx.execute<Pending>(sql`
      SELECT i.id AS interview_id, ip.user_id, u.name AS user_name, u.email AS user_email, m.status AS member_status,
             i.end_at, i.start_at, i.timezone, coalesce(a.owner_id, i.created_by) AS owner_id, a.id AS application_id,
             c.first_name || ' ' || c.last_name AS candidate_name, j.title AS job_title, r.count, r.last_sent_at
      FROM interviews i
      JOIN interview_participants ip ON ip.interview_id = i.id
      JOIN users u ON u.id = ip.user_id
      LEFT JOIN memberships m ON m.user_id = ip.user_id AND m.tenant_id = i.tenant_id
      JOIN applications a ON a.id = i.application_id
      JOIN candidates c ON c.id = a.candidate_id
      JOIN jobs j ON j.id = i.job_id
      LEFT JOIN scorecard_reminders r ON r.interview_id = i.id AND r.user_id = ip.user_id
      WHERE i.status = 'scheduled'
        AND i.end_at < ${now} AND i.end_at > ${new Date(now.getTime() - LOOKBACK_DAYS * 24 * HOUR)}
        AND a.archived_at IS NULL AND c.anonymized_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM scorecard_submissions s
                        WHERE s.interview_id = i.id AND s.interviewer_id = ip.user_id AND s.status = 'submitted')`);

    let sent = 0;
    for (const p of rows) {
      const endAt = new Date(p.end_at);
      if (addHours(endAt, settings.delayHours, tz, settings.businessDaysOnly) > now) continue;
      const count = p.count ?? 0;
      if (count >= settings.maxReminders) continue;
      if (p.last_sent_at && now.getTime() - new Date(p.last_sent_at).getTime() < settings.intervalHours * HOUR) continue;

      const cycle = count + 1;
      const when = formatInZone(new Date(p.start_at).toISOString(), p.timezone);
      const link = `/app/interviews/${p.interview_id}`;
      const active = p.member_status === 'active';
      if (active) {
        await this.notifications.create(tx, {
          tenantId,
          userId: p.user_id,
          type: 'scorecard.reminder',
          title: `Évaluation attendue : ${p.candidate_name} — ${p.job_title}`,
          body: `Entretien du ${when}.`,
          link,
          dedupeKey: `reminder:${p.interview_id}:${p.user_id}:${cycle}`,
        });
        if (settings.sendEmail) {
          await this.outbox.enqueue(tx, tenantId, {
            type: 'email.scorecard_reminder',
            payload: {
              to: p.user_email,
              name: p.user_name,
              candidateName: p.candidate_name,
              jobTitle: p.job_title,
              interviewId: p.interview_id,
              startAt: new Date(p.start_at).toISOString(),
              timezone: p.timezone,
            },
          });
        }
      }
      if (p.owner_id && p.owner_id !== p.user_id) {
        await this.notifications.create(tx, {
          tenantId,
          userId: p.owner_id,
          type: 'scorecard.reminder_owner',
          title: active
            ? `Évaluation en retard de ${p.user_name} : ${p.candidate_name}`
            : `Évaluation sans évaluateur actif (${p.user_name}) : ${p.candidate_name}`,
          body: active ? `Entretien du ${when}.` : 'Le compte de l’évaluateur est désactivé : réassignez ou clôturez l’évaluation.',
          link,
          dedupeKey: active ? `reminder-owner:${p.interview_id}:${p.user_id}:${cycle}` : `reminder-redirect:${p.interview_id}:${p.user_id}`,
        });
      }
      await tx
        .insert(scorecardReminders)
        .values({ id: newId(), tenantId, interviewId: p.interview_id, userId: p.user_id, count: active ? cycle : settings.maxReminders, lastSentAt: now })
        .onConflictDoUpdate({
          target: [scorecardReminders.interviewId, scorecardReminders.userId],
          set: { count: active ? cycle : settings.maxReminders, lastSentAt: now },
        });
      sent++;
    }
    return sent;
  }
}
