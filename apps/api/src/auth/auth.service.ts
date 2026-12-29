import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { PERMISSIONS, type LoginInput, type MeDto, type Permission, type SignupInput } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import { generateToken, getDummyHash, hashPassword, hashToken, verifyPassword } from '../common/crypto';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, isUniqueViolation } from '../db/db.service';
import { memberships, signupRequests, tenants, users } from '../db/schema';
import { OutboxService } from '../outbox/outbox.service';
import { createDefaultEmailTemplates } from '../collaboration/defaults';
import { createDefaultSources } from '../recruiting/defaults';
import { SessionService, type AuthContext } from './session.service';

const SIGNUP_TOKEN_TTL_MS = 24 * 3600_000;

const slugTaken = () =>
  new AppError(409, 'SLUG_TAKEN', 'Cet identifiant d’espace est déjà utilisé.', {
    slug: ['Cet identifiant est déjà utilisé'],
  });
const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'Email ou mot de passe incorrect.');

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * US-01.1 — étape 1 : enregistre une demande d'inscription et envoie l'email
   * de confirmation. La réponse est identique que l'email ait déjà un compte ou
   * non, pour ne pas révéler l'existence d'un compte.
   */
  async signup(input: SignupInput): Promise<void> {
    const passwordHash = await hashPassword(input.password);

    await this.db.system.transaction(async (tx) => {
      const [slugOwner] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, input.slug)).limit(1);
      if (slugOwner) throw slugTaken();

      const [existingUser] = await tx.select({ id: users.id }).from(users).where(eq(users.email, input.email)).limit(1);
      if (existingUser) {
        await this.outbox.enqueue(tx, null, { type: 'email.account_exists', payload: { to: input.email } });
        return;
      }

      const { token, hash } = generateToken();
      await tx.insert(signupRequests).values({
        id: newId(),
        email: input.email,
        name: input.name,
        passwordHash,
        organizationName: input.organizationName,
        slug: input.slug,
        tokenHash: hash,
        expiresAt: new Date(Date.now() + SIGNUP_TOKEN_TTL_MS),
      });
      await this.outbox.enqueue(tx, null, {
        type: 'email.signup_confirmation',
        payload: { to: input.email, name: input.name, token },
      });
    });
  }

  /**
   * US-01.1 — étape 2 : la confirmation crée atomiquement le tenant, le compte et
   * le membership Admin propriétaire. Pas de tenant sans Admin possible.
   */
  async confirmSignup(token: string, userAgent?: string): Promise<IssuedSession> {
    try {
      return await this.db.system.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(signupRequests)
          .where(
            and(
              eq(signupRequests.tokenHash, hashToken(token)),
              isNull(signupRequests.consumedAt),
              gt(signupRequests.expiresAt, new Date()),
            ),
          )
          .for('update')
          .limit(1);
        if (!request) {
          throw new AppError(400, 'INVALID_TOKEN', 'Ce lien de confirmation est invalide ou a expiré.');
        }

        const [existingUser] = await tx.select({ id: users.id }).from(users).where(eq(users.email, request.email)).limit(1);
        if (existingUser) {
          throw new AppError(409, 'ACCOUNT_EXISTS', 'Un compte existe déjà pour cette adresse. Connectez-vous.');
        }

        const now = new Date();
        const tenantId = newId();
        const userId = newId();
        const membershipId = newId();

        await tx.insert(tenants).values({ id: tenantId, name: request.organizationName, slug: request.slug });
        await createDefaultSources(tx, tenantId);
        await createDefaultEmailTemplates(tx, tenantId);
        await tx.insert(users).values({
          id: userId,
          email: request.email,
          name: request.name,
          passwordHash: request.passwordHash,
          emailVerifiedAt: now,
        });
        await tx.insert(memberships).values({
          id: membershipId,
          tenantId,
          userId,
          role: 'admin',
          status: 'active',
          joinedAt: now,
        });
        await tx.update(signupRequests).set({ consumedAt: now }).where(eq(signupRequests.id, request.id));

        await this.audit.record(tx, {
          tenantId,
          actorId: userId,
          action: 'tenant.created',
          resourceType: 'tenant',
          resourceId: tenantId,
          metadata: { slug: request.slug },
        });
        await this.audit.record(tx, {
          tenantId,
          actorId: userId,
          action: 'member.activated',
          resourceType: 'membership',
          resourceId: membershipId,
          metadata: { role: 'admin', via: 'signup' },
        });

        return this.sessions.create(tx, { userId, tenantId, userAgent });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'tenants_slug_unique')) throw slugTaken();
      if (isUniqueViolation(err, 'users_email_unique')) {
        throw new AppError(409, 'ACCOUNT_EXISTS', 'Un compte existe déjà pour cette adresse. Connectez-vous.');
      }
      throw err;
    }
  }

  async login(input: LoginInput, userAgent?: string): Promise<IssuedSession> {
    const [user] = await this.db.system
      .select({ id: users.id, passwordHash: users.passwordHash, status: users.status })
      .from(users)
      .where(eq(users.email, input.email))
      .limit(1);

    // Vérification systématique pour un temps de réponse constant.
    const valid = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));
    if (!user || !valid || user.status !== 'active') throw invalidCredentials();

    const [membership] = await this.db.system
      .select({ tenantId: memberships.tenantId })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.status, 'active')))
      .orderBy(asc(memberships.joinedAt))
      .limit(1);
    if (!membership) {
      throw new AppError(403, 'NO_ACTIVE_WORKSPACE', 'Votre compte n’a accès à aucun espace actif.');
    }

    return this.sessions.create(this.db.system, { userId: user.id, tenantId: membership.tenantId, userAgent });
  }

  async logout(auth: AuthContext): Promise<void> {
    await this.sessions.revoke(auth.sessionId);
  }

  async switchTenant(auth: AuthContext, tenantId: string): Promise<void> {
    const [membership] = await this.db.system
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(eq(memberships.userId, auth.userId), eq(memberships.tenantId, tenantId), eq(memberships.status, 'active')),
      )
      .limit(1);
    if (!membership) throw Errors.notFound();
    await this.sessions.switchTenant(auth.sessionId, tenantId);
  }

  async me(auth: AuthContext): Promise<MeDto> {
    const [user] = await this.db.system
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, auth.userId));

    const rows = await this.db.system
      .select({
        id: tenants.id,
        name: tenants.name,
        slug: tenants.slug,
        locale: tenants.locale,
        timezone: tenants.timezone,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
      .where(and(eq(memberships.userId, auth.userId), eq(memberships.status, 'active')))
      .orderBy(asc(tenants.name));

    const current = rows.find((r) => r.id === auth.tenantId);
    if (!user || !current) throw Errors.unauthenticated();

    const permissions = (Object.keys(PERMISSIONS) as Permission[]).filter((p) =>
      (PERMISSIONS[p] as readonly string[]).includes(auth.role),
    );

    return {
      user,
      tenant: {
        id: current.id,
        name: current.name,
        slug: current.slug,
        locale: current.locale as 'fr' | 'en',
        timezone: current.timezone,
      },
      role: auth.role,
      permissions,
      tenants: rows.map(({ id, name, slug, role }) => ({ id, name, slug, role })),
    };
  }
}
