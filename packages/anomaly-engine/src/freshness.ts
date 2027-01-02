import type { DataFreshness } from './types.js';

/** Proposed default maximum observation age. Configurable through MAX_OBSERVATION_AGE_HOURS. */
export const DEFAULT_MAX_OBSERVATION_AGE_HOURS = 144;
/** Proposed default baseline window. Configurable through BASELINE_WINDOW_DAYS. */
export const DEFAULT_BASELINE_WINDOW_DAYS = 90;
/** Small clock-skew tolerance for capture timestamps slightly ahead of the evaluation clock. */
export const FUTURE_OBSERVATION_TOLERANCE_MINUTES = 5;
const FUTURE_OBSERVATION_TOLERANCE_MS = FUTURE_OBSERVATION_TOLERANCE_MINUTES * 60_000;

/**
 * Single UTC observation-date definition used for daily deduplication and baseline day grouping:
 * the UTC calendar date (YYYY-MM-DD) of the satellite capture timestamp.
 * Returns null when the input is not a valid timestamp.
 */
export function observationDateUtc(value: string | Date): string | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export function observationAgeHours(observedAt: string, now: Date): number | null {
  const observed = new Date(observedAt).getTime();
  if (Number.isNaN(observed) || Number.isNaN(now.getTime())) return null;
  // A capture timestamp more than 5 minutes after the evaluation clock is invalid. It must not be
  // treated as fresh data. Returning null makes classifyFreshness report 'unavailable'.
  if (observed - now.getTime() > FUTURE_OBSERVATION_TOLERANCE_MS) return null;
  return Math.max(0, (now.getTime() - observed) / 3_600_000);
}

export function classifyFreshness(ageHours: number | null, usable: boolean, maxObservationAgeHours: number): DataFreshness {
  if (!usable || ageHours === null) return 'unavailable';
  return ageHours <= maxObservationAgeHours ? 'current' : 'stale';
}
