import type { AlertHistory, AssetObservation, MonitoredAsset } from '@orbibound-ai/database';
import { dataFreshnessLabel, formatObservationCapture, observationAgeLabel, resolveDisplayFreshness, type DataFreshness } from './freshness';

/** Mirrors MINIMUM_BASELINE_OBSERVATIONS in @orbibound-ai/anomaly-engine. */
export const MINIMUM_BASELINE_OBSERVATIONS = 3;
/** Mirrors DEFAULT_BASELINE_WINDOW_DAYS in @orbibound-ai/anomaly-engine. */
export const DEFAULT_BASELINE_WINDOW_DAYS = 90;
/** Mirrors DEFAULT_MAX_CLOUD_COVER in @orbibound-ai/anomaly-engine. */
export const MAX_CLOUD_COVER = 20;

export type FarmEvidenceState = 'warming_up' | 'ready' | 'insufficient_data';
export type IndexDirection = 'down' | 'up' | 'unchanged' | null;

export interface EvidenceObservation {
  id: string;
  sceneId: string;
  capturedAt: string;
  processedAt: string;
  isUsable: boolean;
  cloudCover: number;
  ndvi: number | null;
  ndre: number | null;
}

export interface IndexEvidence {
  label: 'NDVI' | 'NDRE';
  baseline: number | null;
  current: number | null;
  percentChange: number | null;
  pointsChange: number | null;
  direction: IndexDirection;
  summary: string;
}

export interface FarmEvidenceAlert {
  explanation: string;
  riskScore: number;
  threshold: number;
  triggeredAt: string;
  sceneId: string;
}

export interface FarmEvidence {
  state: FarmEvidenceState;
  assetId: string;
  assetName: string;
  processingStatus: string;
  stateTitle: string;
  stateMessage: string;
  observationCount: number;
  requiredObservationCount: number;
  remainingObservationCount: number;
  baselineObservationCount: number;
  ndvi: IndexEvidence;
  ndre: IndexEvidence;
  riskScore: number | null;
  threshold: number;
  alert: FarmEvidenceAlert | null;
  alertIsOlderThanCurrent: boolean;
  currentObservedAt: string | null;
  timeline: EvidenceObservation[];
  freshness: DataFreshness;
  freshnessLabel: string;
  observationAge: string | null;
  lastUsableObservedAt: string | null;
  lastUsableCaptureLabel: string;
  maxObservationAgeHours: number;
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function timestampMs(value: string): number {
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

function validTimestampMs(value: string): number | null {
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

function isUsableRow(row: AssetObservation): boolean {
  const cloudCover = Number(row.cloud_cover);
  return row.is_usable === true
    && isFiniteNumber(row.ndvi)
    && isFiniteNumber(row.ndre)
    && Number.isFinite(cloudCover)
    && cloudCover >= 0
    && cloudCover <= MAX_CLOUD_COVER;
}

function percentChange(baseline: number, current: number): number {
  if (baseline === 0) return current === 0 ? 0 : current > 0 ? 100 : -100;
  return ((current - baseline) / Math.abs(baseline)) * 100;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function utcDate(value: string): string | null {
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function sortTimelineDesc(observations: AssetObservation[]): AssetObservation[] {
  return [...observations].sort((a, b) => {
    const byCapture = timestampMs(b.scene_datetime) - timestampMs(a.scene_datetime);
    if (byCapture !== 0) return byCapture;
    const byProcessed = timestampMs(b.created_at) - timestampMs(a.created_at);
    if (byProcessed !== 0) return byProcessed;
    return a.scene_id.localeCompare(b.scene_id);
  });
}

function sortUsableByObservedDesc(observations: AssetObservation[]): AssetObservation[] {
  return [...observations].sort((a, b) => {
    const byObserved = (validTimestampMs(b.observed_at) ?? 0) - (validTimestampMs(a.observed_at) ?? 0);
    if (byObserved !== 0) return byObserved;
    const byCapture = timestampMs(b.scene_datetime) - timestampMs(a.scene_datetime);
    if (byCapture !== 0) return byCapture;
    return a.scene_id.localeCompare(b.scene_id);
  });
}

function buildIndexEvidence(label: 'NDVI' | 'NDRE', baseline: number | null, current: number | null): IndexEvidence {
  if (baseline === null || current === null) {
    return {
      label,
      baseline,
      current,
      percentChange: null,
      pointsChange: null,
      direction: null,
      summary: `${label} data is not available yet. A risk score needs usable ${label} values.`,
    };
  }
  const pct = percentChange(baseline, current);
  const points = current - baseline;
  const change = Math.abs(pct) < 0.05 ? 'unchanged' : pct < 0 ? 'down' : 'up';
  const transition = `${baseline.toFixed(3)} → ${current.toFixed(3)}`;
  const summary = change === 'down'
    ? `${label} is down ${Math.abs(pct).toFixed(1)}% from the clean baseline (${transition}).`
    : change === 'up'
      ? `${label} is up ${Math.abs(pct).toFixed(1)}% from the clean baseline (${transition}).`
      : `${label} is unchanged from the clean baseline (${transition}).`;
  return {
    label,
    baseline: round(baseline, 6),
    current: round(current, 6),
    percentChange: round(pct, 2),
    pointsChange: round(points, 6),
    direction: change,
    summary,
  };
}

function latestAlert(alerts: AlertHistory[]): FarmEvidenceAlert | null {
  if (alerts.length === 0) return null;
  const latest = [...alerts].sort((a, b) => timestampMs(b.triggered_at) - timestampMs(a.triggered_at))[0];
  if (latest === undefined) return null;
  return {
    explanation: latest.explanation,
    riskScore: Number(latest.risk_score),
    threshold: Number(latest.threshold),
    triggeredAt: latest.triggered_at,
    sceneId: latest.scene_id,
  };
}

export interface BuildFarmEvidenceInput {
  asset: MonitoredAsset;
  observations: AssetObservation[];
  /** Newest 100 usable observations, matching the worker history query. Falls back to observations when omitted. */
  usableObservations?: AssetObservation[];
  alerts: AlertHistory[];
  now: Date;
  maxObservationAgeHours: number;
  baselineWindowDays?: number;
}

export function buildFarmEvidence(input: BuildFarmEvidenceInput): FarmEvidence {
  const { asset, observations, alerts, now, maxObservationAgeHours } = input;
  const baselineWindowDays = input.baselineWindowDays ?? DEFAULT_BASELINE_WINDOW_DAYS;
  // data_freshness and last_usable_observed_at come from migration 20261229120000. The generated
  // database types stay unchanged until codegen runs against a migrated database, so this narrow
  // cast carries the two new columns.
  const extended = asset as unknown as MonitoredAsset & { data_freshness?: string | null; last_usable_observed_at?: string | null };

  const timelineRows = sortTimelineDesc(observations);
  const usableSource = input.usableObservations ?? observations;
  const usable = sortUsableByObservedDesc(usableSource.filter(isUsableRow));
  const current = usable[0];
  const currentObservedMs = current === undefined ? null : validTimestampMs(current.observed_at);
  const referenceMs = currentObservedMs ?? now.getTime();
  const windowStartMs = referenceMs - baselineWindowDays * 86_400_000;

  // Match the engine baseline: one usable observation per UTC observation date, inside the baseline window.
  const baselineByDate = new Map<string, AssetObservation>();
  for (const row of usable) {
    if (current !== undefined && row.scene_id === current.scene_id) continue;
    const observedMs = validTimestampMs(row.observed_at);
    if (observedMs === null) continue;
    if (observedMs < windowStartMs || observedMs > referenceMs) continue;
    const date = utcDate(row.observed_at);
    if (date === null) continue;
    const existing = baselineByDate.get(date);
    if (existing === undefined) {
      baselineByDate.set(date, row);
      continue;
    }
    const existingMs = validTimestampMs(existing.observed_at) ?? 0;
    if (observedMs > existingMs || (observedMs === existingMs && row.scene_id < existing.scene_id)) baselineByDate.set(date, row);
  }
  const baselineRows = [...baselineByDate.values()];

  const baselineNdvi = baselineRows.length > 0 ? mean(baselineRows.map((row) => Number(row.ndvi))) : null;
  const baselineNdre = baselineRows.length > 0 ? mean(baselineRows.map((row) => Number(row.ndre))) : null;
  const currentNdvi = current !== undefined && isFiniteNumber(current.ndvi) ? Number(current.ndvi) : null;
  const currentNdre = current !== undefined && isFiniteNumber(current.ndre) ? Number(current.ndre) : null;

  const observationCount = usable.length;
  const baselineObservationCount = baselineRows.length;
  const remainingObservationCount = Math.max(0, MINIMUM_BASELINE_OBSERVATIONS - baselineObservationCount);

  const claimsScored = asset.processing_status === 'ready' || asset.processing_status === 'complete';
  const hasEnoughEvidence = observationCount >= MINIMUM_BASELINE_OBSERVATIONS
    && baselineObservationCount >= MINIMUM_BASELINE_OBSERVATIONS
    && current !== undefined
    && currentNdvi !== null
    && currentNdre !== null;
  const state: FarmEvidenceState = claimsScored ? (hasEnoughEvidence ? 'ready' : 'insufficient_data') : 'warming_up';

  const riskScore = state === 'ready' && isFiniteNumber(asset.risk_score) ? Number(asset.risk_score) : null;

  const lastUsableObservedAt = extended.last_usable_observed_at ?? (current === undefined ? null : current.observed_at);
  const freshness = resolveDisplayFreshness(extended.data_freshness, lastUsableObservedAt, now, maxObservationAgeHours);
  const freshnessLabel = dataFreshnessLabel(freshness);
  const lastUsableCaptureLabel = formatObservationCapture(lastUsableObservedAt);
  const alert = latestAlert(alerts);
  const currentObservedAt = current === undefined ? null : current.observed_at;
  const alertTriggeredMs = alert === null ? null : validTimestampMs(alert.triggeredAt);
  const alertIsOlderThanCurrent = alert !== null && (
    (currentObservedMs !== null && alertTriggeredMs !== null && alertTriggeredMs < currentObservedMs)
    || (current !== undefined && alert.sceneId !== current.scene_id)
  );

  let stateTitle: string;
  let stateMessage: string;
  if (state === 'warming_up') {
    stateTitle = 'Warming up';
    if (remainingObservationCount === 0) {
      stateMessage = `Baseline observations are collected. Waiting for the worker to mark this field ready. A risk score is shown only after the field is ready.`;
    } else {
      stateMessage = `This field does not have enough valid baseline observations yet. ${baselineObservationCount} of ${MINIMUM_BASELINE_OBSERVATIONS} clean baseline observations collected. ${remainingObservationCount} more valid observation${remainingObservationCount === 1 ? '' : 's'} needed before a risk score can be shown.`;
    }
  } else if (state === 'insufficient_data') {
    stateTitle = 'Insufficient data';
    if (observationCount === 0) {
      stateMessage = 'Insufficient data. No usable NDVI and NDRE observations are available for this field yet. A risk score is not shown.';
    } else if (observationCount < MINIMUM_BASELINE_OBSERVATIONS) {
      stateMessage = `Insufficient data. This field has ${observationCount} valid observation${observationCount === 1 ? '' : 's'}, but at least ${MINIMUM_BASELINE_OBSERVATIONS} valid observations are needed before a risk score can be shown.`;
    } else if (baselineObservationCount < MINIMUM_BASELINE_OBSERVATIONS) {
      stateMessage = `Insufficient data. The clean baseline needs at least ${MINIMUM_BASELINE_OBSERVATIONS} valid observations. ${baselineObservationCount} available. A risk score is not shown.`;
    } else {
      stateMessage = 'Insufficient data. The latest observation does not have usable NDVI and NDRE values. A risk score is not shown.';
    }
  } else if (freshness === 'stale') {
    stateTitle = 'Stale observation data';
    stateMessage = `The newest usable observation is stale. It is older than the ${maxObservationAgeHours}-hour maximum observation age. The values and risk score shown are the last known evidence, not fresh data.`;
  } else if (freshness === 'unavailable') {
    stateTitle = 'Observation freshness unavailable';
    stateMessage = 'Freshness cannot be confirmed for the newest usable observation. The values and risk score shown are the last known evidence.';
  } else {
    stateTitle = 'Evidence ready';
    stateMessage = `Evidence is ready. ${observationCount} valid observation${observationCount === 1 ? '' : 's'} recorded, including ${baselineObservationCount} clean baseline observations.`;
  }

  const timeline: EvidenceObservation[] = timelineRows.map((row) => ({
    id: row.id,
    sceneId: row.scene_id,
    capturedAt: row.scene_datetime,
    processedAt: row.created_at,
    isUsable: isUsableRow(row),
    cloudCover: Number(row.cloud_cover),
    ndvi: isFiniteNumber(row.ndvi) ? Number(row.ndvi) : null,
    ndre: isFiniteNumber(row.ndre) ? Number(row.ndre) : null,
  }));

  return {
    state,
    assetId: asset.id,
    assetName: asset.asset_name,
    processingStatus: asset.processing_status,
    stateTitle,
    stateMessage,
    observationCount,
    requiredObservationCount: MINIMUM_BASELINE_OBSERVATIONS,
    remainingObservationCount,
    baselineObservationCount,
    ndvi: buildIndexEvidence('NDVI', baselineNdvi, currentNdvi),
    ndre: buildIndexEvidence('NDRE', baselineNdre, currentNdre),
    riskScore,
    threshold: Number(asset.alert_threshold),
    alert,
    alertIsOlderThanCurrent,
    currentObservedAt,
    timeline,
    freshness,
    freshnessLabel,
    observationAge: freshness === 'unavailable' ? null : observationAgeLabel(lastUsableObservedAt, now),
    lastUsableObservedAt,
    lastUsableCaptureLabel,
    maxObservationAgeHours,
  };
}
