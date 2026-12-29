import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { TENANT_WIDE_RECRUITING_ROLES } from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { Errors } from '../common/errors';
import type { Tx } from '../db/db.service';
import { applications, candidates, jobs } from '../db/schema';

/**
 * Scopes de visibilité (PRD §2.1). La RLS isole déjà le tenant ; ces règles
 * restreignent en plus selon le rôle :
 * - Admin / Recruteur : toutes les offres du tenant (TENANT) ;
 * - Hiring Manager : uniquement les offres dont il est responsable (ASSIGNED_JOBS),
 *   et les candidats qui y ont postulé, avec des données minimisées ;
 * - Interviewer : aucune offre (scope ASSIGNED_INTERVIEWS au Lot 2).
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
    if (auth.role === 'hiring_manager') return eq(jobs.hiringManagerId, auth.userId);
    return sql`false`;
  }

  candidateScope(auth: AuthContext): SQL {
    const notMerged = isNull(candidates.mergedIntoId);
    if (this.isTenantWide(auth)) return notMerged;
    if (auth.role === 'hiring_manager') {
      return and(
        notMerged,
        sql`EXISTS (SELECT 1 FROM ${applications} a JOIN ${jobs} j ON j.id = a.job_id
                    WHERE a.candidate_id = ${candidates.id} AND j.hiring_manager_id = ${auth.userId})`,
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
      .where(and(eq(applications.id, applicationId), this.jobScope(auth)))
      .limit(1);
    const [row] = opts.forUpdate ? await query.for('update', { of: applications }) : await query;
    if (!row) throw Errors.notFound();
    return row;
  }
}
