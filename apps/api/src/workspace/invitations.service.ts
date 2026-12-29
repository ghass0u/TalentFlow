import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { AcceptInvitationInput, InvitationPreviewDto } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { IssuedSession } from '../auth/auth.service';
import { SessionService, type AuthContext } from '../auth/session.service';
import { hashPassword, hashToken, verifyPassword } from '../common/crypto';
import { AppError } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { invitations, memberships, tenants, users } from '../db/schema';

const invalidInvitation = () => new AppError(400, 'INVALID_INVITATION', 'Cette invitation est invalide.');
const expiredInvitation = () =>
  new AppError(410, 'INVITATION_EXPIRED', 'Cette invitation a expiré. Demandez-en une nouvelle à votre administrateur.');

/**
 * Parcours public d'acceptation d'invitation. Le tenant n'est pas encore connu
 * (seul le jeton l'est) : les requêtes passent par la connexion système, en
 * filtrant toujours par l'invitation retrouvée.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly db: DbService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async preview(token: string): Promise<InvitationPreviewDto> {
    const invitation = await this.findUsable(this.db.system, token);
    const [tenant] = await this.db.system
      .select({ name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, invitation.tenantId));
    const [user] = await this.db.system.select({ id: users.id }).from(users).where(eq(users.email, invitation.email));
    return {
      organizationName: tenant!.name,
      email: invitation.email,
      role: invitation.role,
      accountExists: Boolean(user),
    };
  }

  /**
   * Accepte une invitation :
   * - compte inexistant : nom et mot de passe requis, l'email est vérifié par le jeton ;
   * - compte existant : l'utilisateur doit être connecté avec ce compte ou fournir son mot de passe.
   */
  async accept(input: AcceptInvitationInput, current: AuthContext | undefined, userAgent?: string): Promise<IssuedSession> {
    const passwordHash = input.password ? await hashPassword(input.password) : null;

    return this.db.system.transaction(async (tx) => {
      const invitation = await this.findUsable(tx, input.token, true);
      const now = new Date();

      const [existingUser] = await tx
        .select({ id: users.id, passwordHash: users.passwordHash, status: users.status })
        .from(users)
        .where(eq(users.email, invitation.email))
        .limit(1);

      let userId: string;
      if (existingUser) {
        if (existingUser.status !== 'active') throw invalidInvitation();
        const viaSession = current?.userId === existingUser.id;
        const viaPassword = input.password ? await verifyPassword(input.password, existingUser.passwordHash) : false;
        if (!viaSession && !viaPassword) {
          throw new AppError(401, 'INVALID_CREDENTIALS', 'Un compte existe pour cette adresse : saisissez son mot de passe.', {
            password: ['Mot de passe du compte existant requis'],
          });
        }
        userId = existingUser.id;
      } else {
        if (!input.name || !passwordHash) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Certains champs sont invalides.', {
            ...(input.name ? {} : { name: ['Nom requis'] }),
            ...(passwordHash ? {} : { password: ['Mot de passe requis'] }),
          });
        }
        userId = newId();
        await tx.insert(users).values({
          id: userId,
          email: invitation.email,
          name: input.name,
          passwordHash,
          emailVerifiedAt: now,
        });
      }

      const [membership] = await tx
        .select({ id: memberships.id, status: memberships.status })
        .from(memberships)
        .where(and(eq(memberships.tenantId, invitation.tenantId), eq(memberships.userId, userId)))
        .limit(1);
      if (membership?.status === 'disabled') {
        throw new AppError(409, 'MEMBERSHIP_DISABLED', 'Votre accès à cet espace a été désactivé par un administrateur.');
      }

      let membershipId = membership?.id;
      if (!membershipId) {
        membershipId = newId();
        await tx.insert(memberships).values({
          id: membershipId,
          tenantId: invitation.tenantId,
          userId,
          role: invitation.role,
          status: 'active',
          invitedBy: invitation.invitedBy,
          joinedAt: now,
        });
        await this.audit.record(tx, {
          tenantId: invitation.tenantId,
          actorId: userId,
          action: 'member.activated',
          resourceType: 'membership',
          resourceId: membershipId,
          metadata: { role: invitation.role, via: 'invitation', invitationId: invitation.id },
        });
      }

      await tx.update(invitations).set({ status: 'accepted', acceptedAt: now }).where(eq(invitations.id, invitation.id));

      if (current) await this.sessions.revoke(current.sessionId);
      return this.sessions.create(tx, { userId, tenantId: invitation.tenantId, userAgent });
    });
  }

  private async findUsable(db: DbService['system'] | Tx, token: string, lock = false) {
    const query = db.select().from(invitations).where(eq(invitations.tokenHash, hashToken(token))).limit(1);
    const [invitation] = lock ? await query.for('update') : await query;
    if (!invitation || invitation.status === 'revoked' || invitation.status === 'accepted') throw invalidInvitation();
    if (invitation.status === 'expired' || invitation.expiresAt <= new Date()) {
      if (invitation.status === 'pending') {
        await db.update(invitations).set({ status: 'expired' }).where(eq(invitations.id, invitation.id));
      }
      throw expiredInvitation();
    }
    return invitation;
  }
}
