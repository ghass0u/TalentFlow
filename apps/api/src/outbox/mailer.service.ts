import { Inject, Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ROLE_LABELS, type Role } from '@talentflow/shared';
import { APP_CONFIG, type AppConfig } from '../config/config';
import type { OutboxMessage } from './outbox.service';

interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(title: string, paragraphs: string[], cta?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:24px">${escapeHtml(p)}</p>`).join('');
  const button = cta
    ? `<p style="margin:24px 0"><a href="${escapeHtml(cta.url)}" style="background:#4338CA;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(cta.label)}</a></p>
       <p style="margin:0 0 16px;font-size:14px;color:#374151">Ou copiez ce lien : ${escapeHtml(cta.url)}</p>`
    : '';
  return `<!doctype html><html lang="fr"><body style="font-family:Inter,ui-sans-serif,system-ui;color:#111827;background:#F9FAFB;padding:32px">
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

  render(message: OutboxMessage): Email | null {
    const web = this.config.WEB_ORIGIN;
    switch (message.type) {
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
          html: layout('Candidature bien reçue', paragraphs),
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
      default:
        return null;
    }
  }

  async send(message: OutboxMessage): Promise<void> {
    const email = this.render(message);
    if (!email) return;
    await this.transport.sendMail({ from: this.config.MAIL_FROM, ...email });
  }
}
