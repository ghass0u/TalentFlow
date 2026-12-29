import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { TENANT_WIDE_RECRUITING_ROLES } from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import type { Tx } from '../db/db.service';
import { applications, candidates, interviews, jobs } from '../db/schema';

/**
 * Scopes de visibilité (PRD §2.1). La RLS isole déjà le tenant ; ces règles
 * restreignent en plus selon le rôle :
 * - Admin / Recruteur : toutes les offres du tenant (TENANT) ;
 * - Hiring Manager : uniquement les offres dont il est responsable (ASSIGNED_JOBS),
 *   et les candidats qui y ont postulé, avec des données minimisées ;
 *   ou dont il est membre de l'équipe (US-06.1) ;
 * - Interviewer : aucune offre ; uniquement les entretiens auxquels il participe
 *   (ASSIGNED_INTERVIEWS), avec le contexte minimal nécessaire.
 * Une ressource hors scope est traitée comme inexistante (404).
 */
@Injectable()
export class RecruitingAccess {
  isTenantWide(auth: AuthContext): boolean {
    return TENANT_WIDE_RECRUITING_ROLES.includes(auth.role);
  }

  /** Les rôles à données minimisées ne voient ni email ni téléphone des candidats. */
  seesContactDetails(auth: AuthContext): boolean {
    return this.isTenantWide(auth);
  }

  jobScope(auth: AuthContext): SQL {
    if (this.isTenantWide(auth)) return sql`true`;
    if (auth.role === 'hiring_manager') {
      // Colonnes externes qualifiées : `${jobs.id}` serait rendu sans nom de table dans la sous-requête.
      return sql`(${jobs.hiringManagerId} = ${auth.userId} OR EXISTS (
        SELECT 1 FROM job_team_members tm WHERE tm.job_id = "jobs"."id" AND tm.user_id = ${auth.userId}))`;
    }
    return sql`false`;
  }

  /** Condition SQL « l'offre j (alias) est dans le scope du Hiring Manager ». */
  private hmJobCondition(alias: string, userId: string): SQL {
    return sql`(${sql.raw(alias)}.hiring_manager_id = ${userId} OR EXISTS (
      SELECT 1 FROM job_team_members tm WHERE tm.job_id = ${sql.raw(alias)}.id AND tm.user_id = ${userId}))`;
  }

  /** Entretiens visibles : tout le tenant, les offres du HM, ou ceux auxquels on participe. */
  interviewScope(auth: AuthContext): SQL {
    const notArchived = sql`EXISTS (SELECT 1 FROM applications a WHERE a.id = "interviews"."application_id" AND a.archived_at IS NULL)`;
    return sql`(${notArchived} AND ${this.interviewAccess(auth)})`;
  }

  private interviewAccess(auth: AuthContext): SQL {
    if (this.isTenantWide(auth)) return sql`true`;
    const participant = sql`EXISTS (SELECT 1 FROM interview_participants ip
      WHERE ip.interview_id = "interviews"."id" AND ip.user_id = ${auth.userId})`;
    if (auth.role === 'hiring_manager') {
      return sql`(${participant} OR EXISTS (SELECT 1 FROM jobs j WHERE j.id = "interviews"."job_id" AND ${this.hmJobCondition('j', auth.userId)}))`;
    }
    return participant;
  }

  async getInterview(tx: Tx, auth: AuthContext, interviewId: string, opts: { forUpdate?: boolean } = {}) {
    const query = tx
      .select()
      .from(interviews)
      .where(and(eq(interviews.id, interviewId), this.interviewScope(auth)))
      .limit(1);
    const [row] = opts.forUpdate ? await query.for('update') : await query;
    if (!row) throw Errors.notFound();
    return row;
  }

  /**
   * Accès « collaboration » à une candidature : scope de l'offre, ou participation
   * à l'un de ses entretiens (Interviewer : commentaires d'équipe uniquement).
   */
  async getApplicationForCollaboration(tx: Tx, auth: AuthContext, applicationId: string) {
    const participant = sql`EXISTS (SELECT 1 FROM interviews i JOIN interview_participants ip ON ip.interview_id = i.id
      WHERE i.application_id = "applications"."id" AND ip.user_id = ${auth.userId})`;
    const [row] = await tx
      .select({ application: applications, job: jobs, inJobScope: sql<boolean>`${this.jobScope(auth)}` })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.id, applicationId), isNull(applications.archivedAt), sql`(${this.jobScope(auth)} OR ${participant})`))
      .limit(1);
    if (!row) throw Errors.notFound();
    return row;
  }

  candidateScope(auth: AuthContext): SQL {
    // Hors base active : profils fusionnés et dossiers archivés (archive probatoire, accès via la conformité).
    const notMerged = and(isNull(candidates.mergedIntoId), isNull(candidates.archivedAt))!;
    if (this.isTenantWide(auth)) return notMerged;
    if (auth.role === 'hiring_manager') {
      return and(
        notMerged,
        sql`EXISTS (SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
                    WHERE a.candidate_id = "candidates"."id" AND ${this.hmJobCondition('j', auth.userId)})`,
      )!;
    }
    return sql`false`;
  }

  async getJob(tx: Tx, auth: AuthContext, jobId: string, opts: { forUpdate?: boolean } = {}) {
    const query = tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, jobId), this.jobScope(auth)))
      .limit(1);
    const [job] = opts.forUpdate ? await query.for('update') : await query;
    if (!job) throw Errors.notFound();
    return job;
  }

  async getCandidate(tx: Tx, auth: AuthContext, candidateId: string, opts: { forUpdate?: boolean } = {}) {
    const query = tx
      .select()
      .from(candidates)
      .where(and(eq(candidates.id, candidateId), this.candidateScope(auth)))
      .limit(1);
    const [candidate] = opts.forUpdate ? await query.for('update') : await query;
    if (!candidate) throw Errors.notFound();
    return candidate;
  }

  async getApplication(tx: Tx, auth: AuthContext, applicationId: string, opts: { forUpdate?: boolean } = {}) {
    const query = tx
      .select({ application: applications, job: jobs })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.id, applicationId), isNull(applications.archivedAt), this.jobScope(auth)))
      .limit(1);
    const [row] = opts.forUpdate ? await query.for('update', { of: applications }) : await query;
    if (!row) throw Errors.notFound();
    return row;
  }
}
