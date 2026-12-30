export type DataFreshness = 'current' | 'stale' | 'unavailable';

export function normalizeDataFreshness(value: string | null | undefined): DataFreshness {
  return value === 'current' || value === 'stale' ? value : 'unavailable';
}

/** Default dashboard freshness limit. Mirrors MAX_OBSERVATION_AGE_HOURS=144. */
export const DEFAULT_MAX_OBSERVATION_AGE_HOURS = 144;
const FUTURE_TOLERANCE_MS = 5 * 60_000;

/**
 * Compute display freshness from the last usable observation time and the current time, so the
 * badge ages correctly even when the worker is not running or runs keep failing.
 */
export function resolveDisplayFreshness(stored: string | null | undefined, lastUsableObservedAt: string | null | undefined, now: Date, maxObservationAgeHours = DEFAULT_MAX_OBSERVATION_AGE_HOURS): DataFreshness {
  if (lastUsableObservedAt === null || lastUsableObservedAt === undefined) return 'unavailable';
  const capturedAt = new Date(lastUsableObservedAt).getTime();
  if (Number.isNaN(capturedAt) || Number.isNaN(now.getTime())) return 'unavailable';
  if (capturedAt - now.getTime() > FUTURE_TOLERANCE_MS) return 'unavailable';
  const ageHours = Math.max(0, now.getTime() - capturedAt) / 3_600_000;
  return ageHours <= maxObservationAgeHours ? 'current' : 'stale';
}

export function dataFreshnessLabel(value: string | null | undefined): string {
  const freshness = normalizeDataFreshness(value);
  if (freshness === 'current') return 'Current data';
  if (freshness === 'stale') return 'Stale data';
  return 'Data unavailable';
}

export function formatObservationCapture(value: string | null): string {
  if (value === null) return 'No usable observation';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'No usable observation';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date);
}

/** Observation age in UTC. The dashboard shows the capture date and age so stale scores are not hidden. */
export function observationAgeLabel(observedAt: string | null, now: Date): string {
  if (observedAt === null) return 'No usable observation';
  const capturedAt = new Date(observedAt).getTime();
  if (Number.isNaN(capturedAt) || Number.isNaN(now.getTime())) return 'No usable observation';
  const hours = Math.max(0, now.getTime() - capturedAt) / 3_600_000;
  if (hours < 48) return `${hours.toFixed(1)} hours old`;
  return `${(hours / 24).toFixed(1)} days old`;
}
