import { Inject, Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { formatInZone, INTERVIEW_KIND_LABELS, ROLE_LABELS, type InterviewKind, type Role } from '@talentflow/shared';
import { APP_CONFIG, type AppConfig } from '../config/config';
import type { CandidateEmail, OutboxMessage } from './outbox.service';

interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  /** Invitation calendrier (RFC 5545) jointe : compatible Google Agenda, Outlook, Apple Calendar. */
  icalEvent?: { method: 'REQUEST' | 'CANCEL'; filename: string; content: string };
}

const icsDate = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);

/** Évènement iCalendar minimal ; l'UID stable et la SEQUENCE évitent les doublons à la mise à jour. */
export function buildIcs(e: {
  uid: string;
  sequence: number;
  method: 'REQUEST' | 'CANCEL';
  startAt: string;
  endAt: string;
  summary: string;
  description: string;
  location: string | null;
  attendee: string;
}): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TalentFlow//Entretiens//FR',
    `METHOD:${e.method}`,
    'BEGIN:VEVENT',
    `UID:${e.uid}`,
    `SEQUENCE:${e.sequence}`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(e.startAt)}`,
    `DTEND:${icsDate(e.endAt)}`,
    `SUMMARY:${icsText(e.summary)}`,
    `DESCRIPTION:${icsText(e.description)}`,
    ...(e.location ? [`LOCATION:${icsText(e.location)}`] : []),
    `ATTENDEE;ROLE=REQ-PARTICIPANT:mailto:${e.attendee}`,
    `STATUS:${e.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n');
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Couleurs de marque (docs/brand/BRAND-GUIDELINES.md). Pas de logo SVG : les clients mail les bloquent. */
/** `branded: false` pour les messages aux candidats, envoyés au nom de l'entreprise cliente. */
function layout(title: string, paragraphs: string[], cta?: { label: string; url: string }, branded = true): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:24px">${escapeHtml(p)}</p>`).join('');
  const button = cta
    ? `<p style="margin:24px 0"><a href="${escapeHtml(cta.url)}" style="background:#111426;color:#F7F6F2;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(cta.label)}</a></p>
       <p style="margin:0 0 16px;font-size:14px;color:#374151">Ou copiez ce lien : ${escapeHtml(cta.url)}</p>`
    : '';
  return `<!doctype html><html lang="fr"><body style="font-family:Inter,Manrope,Arial,sans-serif;color:#111426;background:#F7F6F2;padding:32px">
  ${branded ? '<p style="max-width:560px;margin:0 auto 16px;font-size:18px;font-weight:500;color:#111426">TalentFlow</p>' : ''}
  <div style="max-width:560px;margin:auto;background:#fff;border:1px solid #E5E7EB;border-radius:12px;padding:32px">
  <h1 style="font-size:20px;margin:0 0 16px">${escapeHtml(title)}</h1>${body}${button}</div></body></html>`;
}

/**
 * Adaptateur d'envoi (PRD §5.5 : fournisseur abstrait derrière une interface).
 * En local, SMTP vers Mailpit (http://localhost:8025).
 */
@Injectable()
export class MailerService {
  private readonly transport: Transporter;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: false,
    });
  }

  render(message: OutboxMessage | CandidateEmail): Email | null {
    const web = this.config.WEB_ORIGIN;
    switch (message.type) {
      case 'email.interview': {
        const p = message.payload;
        const when = formatInZone(p.startAt, p.timezone);
        const kind = INTERVIEW_KIND_LABELS[p.kind as InterviewKind] ?? p.kind;
        const url = `${web}/app/interviews/${p.interviewId}`;
        const title = {
          scheduled: 'Nouvel entretien',
          rescheduled: 'Entretien déplacé',
          cancelled: 'Entretien annulé',
        }[p.change];
        const paragraphs = [
          `Bonjour ${p.name},`,
          p.change === 'cancelled'
            ? `L’entretien ${kind.toLowerCase()} avec ${p.candidateName} (${p.jobTitle}) prévu le ${when} est annulé.`
            : `${p.organizerName} vous ${p.change === 'scheduled' ? 'a ajouté·e à' : 'informe d’un changement pour'} l’entretien ${kind.toLowerCase()} avec ${p.candidateName} pour le poste « ${p.jobTitle} ».`,
          ...(p.change !== 'cancelled' ? [`Date : ${when}`] : []),
          ...(p.change !== 'cancelled' && (p.location || p.meetingUrl) ? [`Lieu : ${[p.location, p.meetingUrl].filter(Boolean).join(' — ')}`] : []),
          ...(p.reason ? [`Motif : ${p.reason}`] : []),
          ...(p.calendarSynced ? [`L’entretien est ${p.change === 'cancelled' ? 'retiré de' : 'mis à jour dans'} votre agenda ${p.calendarSynced} automatiquement.`] : []),
          ...(p.change !== 'cancelled' ? ['Après l’entretien, remplissez votre évaluation depuis TalentFlow.'] : []),
        ];
        return {
          to: p.to,
          subject: `${title} : ${p.candidateName} — ${p.jobTitle}`,
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout(title, paragraphs, { label: 'Ouvrir l’entretien', url }),
          // Agenda synchronisé : pas d'invitation .ics, qui créerait un doublon.
          ...(p.calendarSynced
            ? {}
            : {
                icalEvent: {
                  method: p.change === 'cancelled' ? 'CANCEL' : 'REQUEST',
                  filename: 'entretien.ics',
                  content: buildIcs({
                    uid: `${p.interviewId}@talentflow`,
                    sequence: p.sequence,
                    method: p.change === 'cancelled' ? 'CANCEL' : 'REQUEST',
                    startAt: p.startAt,
                    endAt: p.endAt,
                    summary: `Entretien ${kind.toLowerCase()} — ${p.candidateName} (${p.jobTitle})`,
                    description: `Fiche entretien et évaluation : ${url}`,
                    location: p.location ?? p.meetingUrl,
                    attendee: p.to,
                  }),
                },
              }),
        };
      }
      case 'email.team_assignment': {
        const p = message.payload;
        const url = `${web}/app/jobs/${p.jobId}`;
        const paragraphs = [`Bonjour ${p.name},`, `${p.addedBy} vous a ajouté·e à l’équipe de recrutement du poste « ${p.jobTitle} ».`];
        return {
          to: p.to,
          subject: `Vous rejoignez le recrutement « ${p.jobTitle} »`,
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout('Nouvelle équipe de recrutement', paragraphs, { label: 'Voir le recrutement', url }),
        };
      }
      case 'email.candidate_message.resolved': {
        const p = message.payload;
        return {
          to: p.to,
          subject: p.subject,
          text: p.body,
          html: layout(p.subject, p.body.split(/\n{2,}/).map((para) => para.replace(/\n/g, ' ')), undefined, false),
          ...(p.replyTo ? { replyTo: p.replyTo } : {}),
        };
      }
      case 'email.signup_confirmation': {
        // Jeton en fragment d'URL : jamais transmis au serveur ni dans le Referer.
        const url = `${web}/signup/confirm#token=${message.payload.token}`;
        const paragraphs = [
          `Bonjour ${message.payload.name},`,
          'Confirmez votre adresse email pour créer votre espace TalentFlow. Ce lien expire dans 24 heures.',
        ];
        return {
          to: message.payload.to,
          subject: 'Confirmez votre adresse email',
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout('Confirmez votre adresse email', paragraphs, { label: 'Confirmer mon email', url }),
        };
      }
      case 'email.account_exists': {
        const url = `${web}/login`;
        const paragraphs = [
          "Une inscription a été demandée avec cette adresse, mais un compte TalentFlow existe déjà.",
          "Si c'est vous, connectez-vous. Sinon, vous pouvez ignorer ce message.",
        ];
        return {
          to: message.payload.to,
          subject: 'Vous avez déjà un compte TalentFlow',
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout('Vous avez déjà un compte', paragraphs, { label: 'Se connecter', url }),
        };
      }
      case 'email.application_received': {
        const { firstName, jobTitle, organizationName, to } = message.payload;
        const paragraphs = [
          `Bonjour ${firstName},`,
          `Nous avons bien reçu votre candidature au poste « ${jobTitle} » chez ${organizationName}.`,
          'L’équipe recrutement reviendra vers vous après étude de votre dossier.',
        ];
        return {
          to,
          subject: `Candidature reçue : ${jobTitle}`,
          text: paragraphs.join('\n\n'),
          html: layout('Candidature bien reçue', paragraphs, undefined, false),
        };
      }
      case 'email.invitation': {
        const { organizationName, inviterName, role, token, to } = message.payload;
        const url = `${web}/invitations/accept#token=${token}`;
        const paragraphs = [
          `${inviterName} vous invite à rejoindre ${organizationName} sur TalentFlow en tant que ${ROLE_LABELS[role as Role] ?? role}.`,
          'Cette invitation expire dans 7 jours.',
        ];
        return {
          to,
          subject: `Invitation à rejoindre ${organizationName}`,
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout(`Rejoignez ${organizationName}`, paragraphs, { label: "Accepter l'invitation", url }),
        };
      }
      case 'email.scorecard_reminder': {
        const p = message.payload;
        const url = `${web}/app/interviews/${p.interviewId}`;
        const paragraphs = [
          `Bonjour ${p.name},`,
          `Votre évaluation de l’entretien avec ${p.candidateName} (${p.jobTitle}) du ${formatInZone(p.startAt, p.timezone)} est attendue.`,
          'Elle permet à l’équipe de prendre sa décision sur des éléments partagés.',
        ];
        return {
          to: p.to,
          subject: `Évaluation attendue : ${p.candidateName} — ${p.jobTitle}`,
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout('Évaluation attendue', paragraphs, { label: 'Remplir l’évaluation', url }),
        };
      }
      case 'email.notification': {
        const p = message.payload;
        const url = p.link ? `${web}${p.link}` : `${web}/app/notifications`;
        const paragraphs = [`Bonjour ${p.name},`, p.title, ...(p.body ? [p.body] : [])];
        return {
          to: p.to,
          subject: p.title,
          text: `${paragraphs.join('\n\n')}\n\n${url}`,
          html: layout(p.title, paragraphs, { label: 'Ouvrir TalentFlow', url }),
        };
      }
      case 'email.privacy_notice': {
        const p = message.payload;
        const paragraphs = [
          `Bonjour ${p.firstName},`,
          `${p.organizationName} a reçu vos informations professionnelles dans le cadre d’un recrutement. Voici comment elles sont traitées :`,
          ...p.notice.split(/\n{2,}/),
        ];
        return {
          to: p.to,
          subject: `Information sur le traitement de vos données — ${p.organizationName}`,
          text: paragraphs.join('\n\n'),
          html: layout('Vos données de candidature', paragraphs, undefined, false),
        };
      }
      default:
        return null;
    }
  }

  /** Retourne l'identifiant attribué par le fournisseur, s'il y en a un. */
  async send(message: OutboxMessage | CandidateEmail): Promise<string | undefined> {
    const email = this.render(message);
    if (!email) return undefined;
    const info = await this.transport.sendMail({ from: this.config.MAIL_FROM, ...email });
    return typeof info.messageId === 'string' ? info.messageId : undefined;
  }
}
