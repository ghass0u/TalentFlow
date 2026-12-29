import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, lte, ne } from 'drizzle-orm';
import type { InvitationDto, InviteMemberInput, MemberDto, Role } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import { SessionService, type AuthContext } from '../auth/session.service';
import { generateToken } from '../common/crypto';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, isUniqueViolation, type Tx } from '../db/db.service';
import { invitations, memberships, tenants, users } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';

export const INVITATION_TTL_MS = 7 * 24 * 3600_000;

const lastAdmin = () =>
  new AppError(409, 'LAST_ADMIN', 'L’espace doit conserver au moins un Admin actif.');

/**
 * Gestion des membres et invitations (US-01.2). Toutes les opérations passent par
 * la connexion soumise à la RLS du tenant courant.
 */
@Injectable()
export class MembersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly sessions: SessionService,
  ) {}

  async list(auth: AuthContext): Promise<MemberDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const rows = await tx
        .select({
          id: memberships.id,
          userId: memberships.userId,
          name: users.name,
          email: users.email,
          role: memberships.role,
          status: memberships.status,
          joinedAt: memberships.joinedAt,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .orderBy(asc(users.name));
      return rows.map((r) => ({ ...r, joinedAt: r.joinedAt?.toISOString() ?? null }));
    });
  }

  async listInvitations(auth: AuthContext): Promise<InvitationDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      // Les invitations en attente mais échues sont présentées comme expirées.
      await tx
        .update(invitations)
        .set({ status: 'expired' })
        .where(and(eq(invitations.status, 'pending'), lte(invitations.expiresAt, new Date())));
      const rows = await tx
        .select()
        .from(invitations)
        .where(eq(invitations.status, 'pending'))
        .orderBy(desc(invitations.createdAt));
      return rows.map(toInvitationDto);
    });
  }

  async invite(auth: AuthContext, input: InviteMemberInput, requestId: string | null): Promise<InvitationDto> {
    try {
      return await this.db.withTenant(auth.tenantId, async (tx) => {
        const [existing] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(eq(users.email, input.email))
          .limit(1);
        if (existing) {
          throw new AppError(409, 'ALREADY_MEMBER', 'Cette personne fait déjà partie de l’espace.', {
            email: ['Déjà membre de l’espace'],
          });
        }

        // Une invitation échue ne doit pas bloquer une nouvelle invitation.
        await tx
          .update(invitations)
          .set({ status: 'expired' })
          .where(
            and(
              eq(invitations.email, input.email),
              eq(invitations.status, 'pending'),
              lte(invitations.expiresAt, new Date()),
            ),
          );

        const { token, hash } = generateToken();
        const [invitation] = await tx
          .insert(invitations)
          .values({
            id: newId(),
            tenantId: auth.tenantId,
            email: input.email,
            role: input.role,
            tokenHash: hash,
            invitedBy: auth.userId,
            expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
          })
          .returning();

        await this.enqueueInvitationEmail(tx, auth, input.email, input.role, token);
        await this.audit.record(tx, {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          action: 'member.invited',
          resourceType: 'invitation',
          resourceId: invitation!.id,
          metadata: { role: input.role },
          requestId,
        });
        return toInvitationDto(invitation!);
      });
    } catch (err) {
      if (isUniqueViolation(err, 'invitations_pending_uq')) {
        throw new AppError(409, 'INVITATION_PENDING', 'Une invitation est déjà en attente pour cette adresse.', {
          email: ['Invitation déjà en attente'],
        });
      }
      throw err;
    }
  }

  async resendInvitation(auth: AuthContext, invitationId: string, requestId: string | null): Promise<InvitationDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { token, hash } = generateToken();
      const [invitation] = await tx
        .update(invitations)
        .set({ tokenHash: hash, expiresAt: new Date(Date.now() + INVITATION_TTL_MS) })
        .where(and(eq(invitations.id, invitationId), eq(invitations.status, 'pending')))
        .returning();
      if (!invitation) throw Errors.notFound();
      await this.enqueueInvitationEmail(tx, auth, invitation.email, invitation.role, token);
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'member.invitation_resent',
        resourceType: 'invitation',
        resourceId: invitation.id,
        requestId,
      });
      return toInvitationDto(invitation);
    });
  }

  async revokeInvitation(auth: AuthContext, invitationId: string, requestId: string | null): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const [invitation] = await tx
        .update(invitations)
        .set({ status: 'revoked', revokedAt: new Date() })
        .where(and(eq(invitations.id, invitationId), eq(invitations.status, 'pending')))
        .returning({ id: invitations.id });
      if (!invitation) throw Errors.notFound();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'member.invitation_revoked',
        resourceType: 'invitation',
        resourceId: invitation.id,
        requestId,
      });
    });
  }

  async changeRole(auth: AuthContext, membershipId: string, role: Role, requestId: string | null): Promise<MemberDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const member = await this.lockMember(tx, membershipId);
      if (member.role === role) return this.toMemberDto(tx, membershipId);
      if (member.role === 'admin' && member.status === 'active') await this.assertAnotherActiveAdmin(tx, membershipId);

      await tx.update(memberships).set({ role, updatedAt: new Date() }).where(eq(memberships.id, membershipId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'member.role_changed',
        resourceType: 'membership',
        resourceId: membershipId,
        metadata: { from: member.role, to: role },
        requestId,
      });
      return this.toMemberDto(tx, membershipId);
    });
  }

  /** Désactive un membre et révoque immédiatement ses sessions sur ce tenant. */
  async disable(auth: AuthContext, membershipId: string, requestId: string | null): Promise<MemberDto> {
    if (membershipId === auth.membershipId) {
      throw new AppError(409, 'CANNOT_DISABLE_SELF', 'Vous ne pouvez pas désactiver votre propre accès.');
    }
    const result = await this.db.withTenant(auth.tenantId, async (tx) => {
      const member = await this.lockMember(tx, membershipId);
      if (member.status === 'disabled') return { dto: await this.toMemberDto(tx, membershipId), userId: member.userId };
      if (member.role === 'admin') await this.assertAnotherActiveAdmin(tx, membershipId);

      const now = new Date();
      await tx
        .update(memberships)
        .set({ status: 'disabled', disabledAt: now, updatedAt: now })
        .where(eq(memberships.id, membershipId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'member.disabled',
        resourceType: 'membership',
        resourceId: membershipId,
        requestId,
      });
      return { dto: await this.toMemberDto(tx, membershipId), userId: member.userId };
    });
    // Effet immédiat même si la révocation échouait : la résolution de session
    // vérifie aussi le statut du membership à chaque requête.
    await this.sessions.revokeForMembership(result.userId, auth.tenantId);
    return result.dto;
  }

  async enable(auth: AuthContext, membershipId: string, requestId: string | null): Promise<MemberDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const member = await this.lockMember(tx, membershipId);
      if (member.status === 'active') return this.toMemberDto(tx, membershipId);
      await tx
        .update(memberships)
        .set({ status: 'active', disabledAt: null, updatedAt: new Date() })
        .where(eq(memberships.id, membershipId));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'member.enabled',
        resourceType: 'membership',
        resourceId: membershipId,
        requestId,
      });
      return this.toMemberDto(tx, membershipId);
    });
  }

  private async enqueueInvitationEmail(tx: Tx, auth: AuthContext, to: string, role: Role, token: string) {
    const [tenant] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, auth.tenantId));
    const [inviter] = await tx.select({ name: users.name }).from(users).where(eq(users.id, auth.userId));
    await this.outbox.enqueue(tx, auth.tenantId, {
      type: 'email.invitation',
      payload: { to, organizationName: tenant!.name, inviterName: inviter!.name, role, token },
    });
  }

  private async lockMember(tx: Tx, membershipId: string) {
    const [member] = await tx
      .select({ id: memberships.id, userId: memberships.userId, role: memberships.role, status: memberships.status })
      .from(memberships)
      .where(eq(memberships.id, membershipId))
      .for('update');
    if (!member) throw Errors.notFound();
    return member;
  }

  /** Verrouille les Admins actifs pour éviter deux rétrogradations concurrentes. */
  private async assertAnotherActiveAdmin(tx: Tx, excludedMembershipId: string) {
    const others = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(eq(memberships.role, 'admin'), eq(memberships.status, 'active'), ne(memberships.id, excludedMembershipId)),
      )
      .for('update');
    if (others.length === 0) throw lastAdmin();
  }

  private async toMemberDto(tx: Tx, membershipId: string): Promise<MemberDto> {
    const [row] = await tx
      .select({
        id: memberships.id,
        userId: memberships.userId,
        name: users.name,
        email: users.email,
        role: memberships.role,
        status: memberships.status,
        joinedAt: memberships.joinedAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, membershipId));
    if (!row) throw Errors.notFound();
    return { ...row, joinedAt: row.joinedAt?.toISOString() ?? null };
  }
}

function toInvitationDto(i: typeof invitations.$inferSelect): InvitationDto {
  return {
    id: i.id,
    email: i.email,
    role: i.role,
    status: i.status,
    expiresAt: i.expiresAt.toISOString(),
    createdAt: i.createdAt.toISOString(),
  };
}
