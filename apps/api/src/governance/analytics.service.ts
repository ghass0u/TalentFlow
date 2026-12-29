import { Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql, type SQL } from 'drizzle-orm';
import {
  ANALYTICS_MIN_SAMPLE,
  FUNNEL_CATEGORIES,
  KPI_DEFINITIONS_VERSION,
  STAGE_CATEGORY_LABELS,
  zonedTimeToUtc,
  type AnalyticsDashboardDto,
  type AnalyticsQuery,
  type FunnelStepDto,
  type StageCategory,
} from '@talentflow/shared';
import type { AuthContext } from '../auth/session.service';
import { DbService, type Tx } from '../db/db.service';
import { jobs, jobStages, tenants } from '../db/schema';
import { RecruitingAccess } from '../recruiting/access';
import { DAY_MS, durationStat } from './stats';

const inList = (ids: string[]): SQL => sql.join(ids.map((id) => sql`${id}`), sql`, `);

/** Bornes UTC [début, fin) d'une période exprimée en dates locales du tenant. */
export function periodBounds(from: string, to: string, tz: string): { start: Date; end: Date } {
  const next = new Date(Date.parse(`${to}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  // Minuit peut ne pas exister (changement d'heure) : on prend alors 01:00.
  const start = zonedTimeToUtc(from, '00:00', tz) ?? zonedTimeToUtc(from, '01:00', tz)!;
  const end = zonedTimeToUtc(next, '00:00', tz) ?? zonedTimeToUtc(next, '01:00', tz)!;
  return { start, end };
}

interface StepDef {
  key: string;
  label: string;
}

/**
 * Dashboard de recrutement (US-09.1). Toutes les mesures portent sur le même
 * périmètre d'offres (scope du rôle + filtres), calculé une seule fois. Aucune
 * mesure ne porte sur une personne : ce sont des volumes et des délais agrégés.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
  ) {}

  async dashboard(auth: AuthContext, q: AnalyticsQuery): Promise<AnalyticsDashboardDto> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const [tenant] = await tx.select({ timezone: tenants.timezone }).from(tenants).where(eq(tenants.id, auth.tenantId));
      const tz = tenant?.timezone ?? 'Europe/Paris';
      const { start, end } = periodBounds(q.from, q.to, tz);

      const visibleJobs = await tx
        .select({ id: jobs.id, title: jobs.title, department: jobs.department, status: jobs.status })
        .from(jobs)
        .where(and(this.access.jobScope(auth), ne(jobs.status, 'draft')))
        .orderBy(asc(jobs.title));
      const scoped = visibleJobs.filter((j) => (!q.jobId || j.id === q.jobId) && (!q.department || j.department === q.department));
      const ids = scoped.map((j) => j.id);

      const base: AnalyticsDashboardDto = {
        period: { from: q.from, to: q.to, timezone: tz },
        filters: { jobId: q.jobId ?? null, department: q.department ?? null },
        definitionsVersion: KPI_DEFINITIONS_VERSION,
        generatedAt: new Date().toISOString(),
        activeJobs: scoped.filter((j) => j.status === 'open').length,
        newApplications: 0,
        upcomingInterviews: 0,
        byStage: [],
        funnel: [],
        timeInStage: [],
        timeToHire: durationStat([]),
        timeToFill: durationStat([]),
        sources: [],
        options: {
          jobs: visibleJobs.map((j) => ({ id: j.id, title: j.title })),
          departments: [...new Set(visibleJobs.map((j) => j.department).filter((d): d is string => Boolean(d)))].sort(),
        },
      };
      if (ids.length === 0) {
        base.funnel = this.emptyFunnel(await this.steps(tx, q.jobId));
        return base;
      }
      const jobIn = inList(ids);
      const steps = await this.steps(tx, q.jobId && ids.includes(q.jobId) ? q.jobId : undefined);
      const jobMode = Boolean(q.jobId && ids.includes(q.jobId));
      const stepIndex = (row: { stage_id: string; category: StageCategory }) =>
        steps.findIndex((s) => s.key === (jobMode ? row.stage_id : row.category));

      // Volumes instantanés
      const [counts] = (
        await tx.execute<{ new_apps: number; upcoming: number }>(sql`
          SELECT
            (SELECT count(*)::int FROM applications a WHERE a.job_id IN (${jobIn}) AND a.applied_at >= ${start} AND a.applied_at < ${end}) AS new_apps,
            (SELECT count(*)::int FROM interviews i WHERE i.job_id IN (${jobIn}) AND i.status = 'scheduled' AND i.start_at > now()) AS upcoming`)
      ).rows;
      base.newApplications = counts?.new_apps ?? 0;
      base.upcomingInterviews = counts?.upcoming ?? 0;

      const byStage = (
        await tx.execute<{ category: StageCategory; n: number }>(sql`
          SELECT s.category, count(*)::int AS n FROM applications a JOIN job_stages s ON s.id = a.current_stage_id
          WHERE a.job_id IN (${jobIn}) AND a.status = 'active' AND a.archived_at IS NULL
          GROUP BY s.category`)
      ).rows;
      base.byStage = (['new', 'screening', 'interview', 'offer'] as StageCategory[]).map((category) => ({
        category,
        count: byStage.find((r) => r.category === category)?.n ?? 0,
      }));

      // Cohorte de la période : étapes atteintes et source
      const cohort = (
        await tx.execute<{ application_id: string; stage_id: string; category: StageCategory; source_key: string | null; source_name: string | null }>(sql`
          SELECT a.id AS application_id, h.to_stage_id AS stage_id, s.category, src.key AS source_key, src.name AS source_name
          FROM applications a
          JOIN application_stage_history h ON h.application_id = a.id
          JOIN job_stages s ON s.id = h.to_stage_id
          LEFT JOIN sources src ON src.id = a.source_id
          WHERE a.job_id IN (${jobIn}) AND a.applied_at >= ${start} AND a.applied_at < ${end}`)
      ).rows;
      const perApp = new Map<string, { max: number; source: string; sourceLabel: string; interview: boolean; hired: boolean }>();
      for (const r of cohort) {
        const cur = perApp.get(r.application_id) ?? {
          max: 0,
          source: r.source_key ?? 'unknown',
          sourceLabel: r.source_name ?? 'Non renseignée',
          interview: false,
          hired: false,
        };
        const idx = stepIndex(r);
        if (idx >= 0) cur.max = Math.max(cur.max, idx);
        if (['interview', 'offer', 'hired'].includes(r.category)) cur.interview = true;
        if (r.category === 'hired') cur.hired = true;
        perApp.set(r.application_id, cur);
      }
      const reached = steps.map((_, i) => [...perApp.values()].filter((a) => a.max >= i).length);
      base.funnel = steps.map((s, i): FunnelStepDto => {
        const last = i === steps.length - 1;
        const insufficient = reached[i]! < ANALYTICS_MIN_SAMPLE;
        return {
          key: s.key,
          label: s.label,
          reached: reached[i]!,
          conversionToNext: last || insufficient ? null : Math.round((reached[i + 1]! / reached[i]!) * 1000) / 1000,
          insufficient: !last && insufficient,
        };
      });

      const bySource = new Map<string, { key: string; label: string; applications: number; reachedInterview: number; hired: number }>();
      for (const a of perApp.values()) {
        const s = bySource.get(a.source) ?? { key: a.source, label: a.sourceLabel, applications: 0, reachedInterview: 0, hired: 0 };
        s.applications++;
        if (a.interview) s.reachedInterview++;
        if (a.hired) s.hired++;
        bySource.set(a.source, s);
      }
      base.sources = [...bySource.values()].sort((x, y) => y.applications - x.applications || x.label.localeCompare(y.label));

      // Time-in-stage : sorties d'étape survenues pendant la période
      const exits = (
        await tx.execute<{ stage_id: string; category: StageCategory; days: number }>(sql`
          SELECT stage_id, category, extract(epoch FROM (next_at - changed_at)) / 86400 AS days FROM (
            SELECT h.to_stage_id AS stage_id, s.category, h.changed_at,
                   lead(h.changed_at) OVER (PARTITION BY h.application_id ORDER BY h.changed_at, h.id) AS next_at
            FROM application_stage_history h
            JOIN applications a ON a.id = h.application_id
            JOIN job_stages s ON s.id = h.to_stage_id
            WHERE a.job_id IN (${jobIn})
          ) t
          WHERE next_at >= ${start} AND next_at < ${end}`)
      ).rows;
      const stageSteps = steps.filter((s) => s.key !== (jobMode ? steps.at(-1)?.key : 'hired'));
      base.timeInStage = stageSteps.map((s) => ({
        ...s,
        ...durationStat(exits.filter((e) => (jobMode ? e.stage_id : e.category) === s.key).map((e) => Number(e.days))),
      }));

      // Délais d'embauche : première embauche de chaque candidature, pendant la période
      const hires = (
        await tx.execute<{ tth: number | null; ttf: number | null }>(sql`
          SELECT extract(epoch FROM (first_hire - j.opened_at)) / 86400 AS tth,
                 extract(epoch FROM (first_hire - j.published_at)) / 86400 AS ttf
          FROM (
            SELECT a.id, a.job_id, min(h.changed_at) AS first_hire
            FROM applications a
            JOIN application_stage_history h ON h.application_id = a.id
            JOIN job_stages s ON s.id = h.to_stage_id AND s.category = 'hired'
            WHERE a.job_id IN (${jobIn})
            GROUP BY a.id, a.job_id
          ) x JOIN jobs j ON j.id = x.job_id
          WHERE first_hire >= ${start} AND first_hire < ${end}`)
      ).rows;
      base.timeToHire = durationStat(hires.map((h) => h.tth).filter((v): v is number => v !== null).map(Number));
      base.timeToFill = durationStat(hires.map((h) => h.ttf).filter((v): v is number => v !== null).map(Number));
      return base;
    });
  }

  /** Étapes du funnel : celles de l'offre filtrée, sinon les catégories communes à toutes les offres. */
  private async steps(tx: Tx, jobId?: string): Promise<StepDef[]> {
    if (!jobId) return FUNNEL_CATEGORIES.map((c) => ({ key: c, label: STAGE_CATEGORY_LABELS[c] }));
    const rows = await tx
      .select({ id: jobStages.id, label: jobStages.label, category: jobStages.category })
      .from(jobStages)
      .where(and(eq(jobStages.jobId, jobId), eq(jobStages.isActive, true)))
      .orderBy(asc(jobStages.position));
    return rows.filter((r) => r.category !== 'rejected' && r.category !== 'withdrawn').map((r) => ({ key: r.id, label: r.label }));
  }

  private emptyFunnel(steps: StepDef[]): FunnelStepDto[] {
    return steps.map((s) => ({ key: s.key, label: s.label, reached: 0, conversionToNext: null, insufficient: false }));
  }
}
