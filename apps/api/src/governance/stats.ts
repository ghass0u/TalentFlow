import { ANALYTICS_MIN_SAMPLE, type DurationStat } from '@talentflow/shared';

/** Centile par interpolation linéaire (équivalent à percentile_cont). */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Médiane et P75 en jours ; null si l'échantillon est trop petit pour être lisible. */
export function durationStat(days: number[]): DurationStat {
  const sorted = [...days].sort((a, b) => a - b);
  const insufficient = sorted.length < ANALYTICS_MIN_SAMPLE;
  return {
    median: insufficient ? null : round1(percentile(sorted, 0.5)),
    p75: insufficient ? null : round1(percentile(sorted, 0.75)),
    sample: sorted.length,
    insufficient,
  };
}

export const DAY_MS = 86_400_000;
