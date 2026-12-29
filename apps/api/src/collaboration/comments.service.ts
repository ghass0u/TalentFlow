import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { can, type CommentDto, type CreateCommentInput } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { comments, users } from '../db/schema';
import { RecruitingAccess } from '../recruiting/access';

/**
 * Commentaires d'équipe et notes privées TA (EP-06). Seul l'auteur modifie ou
 * supprime (scope OWN_ACTIVITY) ; une suppression laisse une trace dans la timeline.
 */
@Injectable()
export class CommentsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly audit: AuditService,
  ) {}

  /** Les notes privées ne sont visibles que de l'équipe recrutement ayant le scope de l'offre. */
  canSeePrivate(auth: AuthContext, inJobScope: boolean): boolean {
    return inJobScope && can(auth.role, 'notes.private');
  }

  async list(auth: AuthContext, applicationId: string): Promise<CommentDto[]> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { inJobScope } = await this.access.getApplicationForCollaboration(tx, auth, applicationId);
      const rows = await tx
        .select({ c: comments, name: users.name })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.authorId))
        .where(
          and(
            eq(comments.applicationId, applicationId),
            isNull(comments.deletedAt),
            ...(this.canSeePrivate(auth, inJobScope) ? [] : [eq(comments.visibility, 'team')]),
          ),
        )
        .orderBy(asc(comments.createdAt));
      return rows.map((r) => this.toDto(auth, r.c, r.name));
    });
  }

  async create(auth: AuthContext, applicationId: string, input: CreateCommentInput, requestId: string | null): Promise<CommentDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const { inJobScope } = await this.access.getApplicationForCollaboration(tx, auth, applicationId);
      if (input.visibility === 'private' && !this.canSeePrivate(auth, inJobScope)) throw Errors.forbidden();
      const id = newId();
      await tx.insert(comments).values({ id, tenantId: auth.tenantId, applicationId, authorId: auth.userId, body: input.body, visibility: input.visibility });
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'comment.created',
        resourceType: 'comment',
        resourceId: id,
        metadata: { applicationId, visibility: input.visibility },
        requestId,
      });
      return this.load(tx, auth, id);
    });
  }

  async update(auth: AuthContext, commentId: string, body: string, requestId: string | null): Promise<CommentDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const comment = await this.own(tx, auth, commentId);
      await tx.update(comments).set({ body, updatedAt: new Date() }).where(eq(comments.id, comment.id));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'comment.updated',
        resourceType: 'comment',
        resourceId: commentId,
        requestId,
      });
      return this.load(tx, auth, commentId);
    });
  }

  async remove(auth: AuthContext, commentId: string, requestId: string | null): Promise<void> {
    await this.db.withTenant(auth.tenantId, async (tx) => {
      const comment = await this.own(tx, auth, commentId);
      await tx.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, comment.id));
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'comment.deleted',
        resourceType: 'comment',
        resourceId: commentId,
        requestId,
      });
    });
  }

  toDto(auth: AuthContext, c: typeof comments.$inferSelect, authorName: string): CommentDto {
    return {
      id: c.id,
      author: { id: c.authorId, name: authorName },
      body: c.body,
      visibility: c.visibility,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      edited: c.updatedAt.getTime() - c.createdAt.getTime() > 1000,
      canEdit: c.authorId === auth.userId && !c.deletedAt,
    };
  }

  /** Commentaire de l'utilisateur, sur une candidature toujours accessible. */
  private async own(tx: Tx, auth: AuthContext, commentId: string) {
    const [comment] = await tx.select().from(comments).where(and(eq(comments.id, commentId), isNull(comments.deletedAt))).for('update');
    if (!comment) throw Errors.notFound();
    const { inJobScope } = await this.access.getApplicationForCollaboration(tx, auth, comment.applicationId);
    if (comment.visibility === 'private' && !this.canSeePrivate(auth, inJobScope)) throw Errors.notFound();
    if (comment.authorId !== auth.userId) {
      throw new AppError(403, 'NOT_AUTHOR', 'Seul l’auteur peut modifier ou supprimer ce commentaire.');
    }
    return comment;
  }

  private async load(tx: Tx, auth: AuthContext, id: string): Promise<CommentDto> {
    const [row] = await tx.select({ c: comments, name: users.name }).from(comments).innerJoin(users, eq(users.id, comments.authorId)).where(eq(comments.id, id));
    return this.toDto(auth, row!.c, row!.name);
  }
}
