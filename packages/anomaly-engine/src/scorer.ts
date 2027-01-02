import { DEFAULT_BASELINE_WINDOW_DAYS, DEFAULT_MAX_OBSERVATION_AGE_HOURS, classifyFreshness, observationAgeHours, observationDateUtc } from './freshness.js';
import type { AgricultureSignalOptions, AnomalyResult, EvidencePayload, QualityStatus, SceneData, VegetationObservation } from './types.js';

export const MINIMUM_BASELINE_OBSERVATIONS = 3;
export const DEFAULT_MAX_CLOUD_COVER = 20;
export const DEFAULT_NDVI_MEANINGFUL_DECLINE_PERCENT = 10;
export const DEFAULT_NDRE_SUPPORTING_DECLINE_PERCENT = 5;
export const AGRICULTURE_MODEL_VERSION = 'agriculture-v1-ndvi-ndre-b05';

function isFiniteNumber(value: number | null | undefined): value is number { return value !== null && value !== undefined && Number.isFinite(value); }
function mean(values: number[]): number { return values.reduce((sum, value) => sum + value, 0) / values.length; }
function clamp(value: number, min = 0, max = 100): number { return Math.min(max, Math.max(min, value)); }
function round(value: number, places: number): number { const factor = 10 ** places; return Math.round(value * factor) / factor; }
function percentChange(baseline: number, current: number): number { return baseline === 0 ? (current === 0 ? 0 : current > 0 ? 100 : -100) : ((current - baseline) / Math.abs(baseline)) * 100; }

export function calculateNdvi(nir: number, red: number): number | null { const denominator = nir + red; return denominator === 0 ? null : (nir - red) / denominator; }
export function calculateNdre(nir: number, redEdge: number): number | null { const denominator = nir + redEdge; return denominator === 0 ? null : (nir - redEdge) / denominator; }

export function isUsableObservation(observation: Pick<VegetationObservation, 'ndvi' | 'ndre' | 'cloudCover' | 'isUsable'>, maxCloudCover = DEFAULT_MAX_CLOUD_COVER): boolean {
  return observation.isUsable && isFiniteNumber(observation.ndvi) && isFiniteNumber(observation.ndre) && observation.cloudCover >= 0 && observation.cloudCover <= maxCloudCover;
}

export function buildAgricultureSignal(historicalObservations: VegetationObservation[], currentObservation: VegetationObservation, threshold: number, options: AgricultureSignalOptions = {}): EvidencePayload {
  const minimum = options.minimumBaselineObservations ?? MINIMUM_BASELINE_OBSERVATIONS;
  const maxCloudCover = options.maxCloudCover ?? DEFAULT_MAX_CLOUD_COVER;
  const ndviGate = options.ndviMeaningfulDeclinePercent ?? DEFAULT_NDVI_MEANINGFUL_DECLINE_PERCENT;
  const ndreGate = options.ndreSupportingDeclinePercent ?? DEFAULT_NDRE_SUPPORTING_DECLINE_PERCENT;
  const now = options.now ?? new Date();
  const maxObservationAgeHours = options.maxObservationAgeHours ?? DEFAULT_MAX_OBSERVATION_AGE_HOURS;
  const baselineWindowDays = options.baselineWindowDays ?? DEFAULT_BASELINE_WINDOW_DAYS;

  const currentUsable = isUsableObservation(currentObservation, maxCloudCover);
  const ageHours = observationAgeHours(currentObservation.observedAt, now);
  const freshness = classifyFreshness(ageHours, currentUsable, maxObservationAgeHours);
  const observationDate = observationDateUtc(currentObservation.observedAt);
  const displayDate = observationDate ?? 'an unknown date';

  // Baseline window is measured back from the current capture timestamp. One observation per UTC
  // capture date is kept. Tie-break for the same timestamp: lower scene ID wins.
  const currentObservedMs = new Date(currentObservation.observedAt).getTime();
  const referenceMs = Number.isNaN(currentObservedMs) ? now.getTime() : currentObservedMs;
  const windowStartMs = referenceMs - baselineWindowDays * 86_400_000;
  const usableHistory = historicalObservations.filter((observation) => observation.sceneId !== currentObservation.sceneId && isUsableObservation(observation, maxCloudCover));
  const byDate = new Map<string, VegetationObservation>();
  for (const observation of usableHistory) {
    const observedMs = new Date(observation.observedAt).getTime();
    if (Number.isNaN(observedMs) || observedMs < windowStartMs || observedMs > referenceMs) continue;
    const date = observationDateUtc(observation.observedAt);
    if (date === null) continue;
    const existing = byDate.get(date);
    if (existing === undefined) { byDate.set(date, observation); continue; }
    const existingMs = new Date(existing.observedAt).getTime();
    if (observedMs > existingMs || (observedMs === existingMs && observation.sceneId < existing.sceneId)) byDate.set(date, observation);
  }
  const validHistory = [...byDate.values()];

  const baselineNdvi = validHistory.length > 0 ? mean(validHistory.map((observation) => observation.ndvi as number)) : null;
  const baselineNdre = validHistory.length > 0 ? mean(validHistory.map((observation) => observation.ndre as number)) : null;
  const currentNdvi = currentUsable ? currentObservation.ndvi : null;
  const currentNdre = currentUsable ? currentObservation.ndre : null;
  const ndviPercentChange = baselineNdvi !== null && currentNdvi !== null ? percentChange(baselineNdvi, currentNdvi) : null;
  const ndrePercentChange = baselineNdre !== null && currentNdre !== null ? percentChange(baselineNdre, currentNdre) : null;
  const enoughBaseline = validHistory.length >= minimum;
  const qualityStatus: QualityStatus = !enoughBaseline || !currentUsable || freshness === 'unavailable'
    ? 'insufficient_data'
    : freshness === 'stale'
      ? 'stale'
      : 'pass';
  const ndviDecline = ndviPercentChange !== null && ndviPercentChange <= -ndviGate;
  const ndreDecline = ndrePercentChange !== null && ndrePercentChange <= -ndreGate;
  const ndviRisk = ndviPercentChange === null ? 0 : clamp(-ndviPercentChange * 2.5);
  const ndreRisk = ndrePercentChange === null ? 0 : clamp(-ndrePercentChange * 2.5);
  const riskScore = enoughBaseline && currentUsable ? Math.round(ndviRisk * 0.65 + ndreRisk * 0.35) : 0;
  const thresholdCrossed = enoughBaseline && currentUsable && freshness === 'current' && riskScore >= threshold;
  const alertConfirmed = thresholdCrossed && qualityStatus === 'pass' && ndviDecline && ndreDecline;
  const status = enoughBaseline ? 'ready' : 'warming_up';
  const ageLabel = ageHours === null ? 'an unknown number of hours' : `${ageHours.toFixed(1)} hours`;
  const explanation = freshness === 'stale'
    ? `The latest usable observation was captured on ${displayDate} and is ${ageLabel} old at evaluation time. This is older than the ${maxObservationAgeHours}-hour maximum observation age, so stale data cannot confirm a new alert.`
    : alertConfirmed && ndviPercentChange !== null && ndrePercentChange !== null
      ? `Significant decline in crop health detected in this area. NDVI decreased ${Math.abs(ndviPercentChange).toFixed(1)}% from the clean-image baseline, while NDRE decreased ${Math.abs(ndrePercentChange).toFixed(1)}%. Latest usable observation was captured on ${displayDate} (${ageLabel} old at evaluation time) with ${currentObservation.cloudCover.toFixed(1)}% cloud cover.`
      : status === 'warming_up'
        ? `Baseline is being built. A risk score will appear after enough valid observations are collected. ${validHistory.length} of ${minimum} valid observations are available.`
        : !currentUsable ? 'No usable observation is available for scoring.' : 'No confirmed multi-index alert was generated for the latest usable observation.';
  return {
    riskScore,
    explanation,
    baselineValue: baselineNdvi ?? 0,
    currentValue: currentNdvi ?? 0,
    percentChange: ndviPercentChange ?? 0,
    zScore: 0,
    baselineNdvi: baselineNdvi === null ? null : round(baselineNdvi, 6),
    currentNdvi: currentNdvi === null ? null : round(currentNdvi, 6),
    ndviPercentChange: ndviPercentChange === null ? null : round(ndviPercentChange, 2),
    baselineNdre: baselineNdre === null ? null : round(baselineNdre, 6),
    currentNdre: currentNdre === null ? null : round(currentNdre, 6),
    ndrePercentChange: ndrePercentChange === null ? null : round(ndrePercentChange, 2),
    observationCount: validHistory.length,
    qualityStatus,
    thresholdCrossed,
    alertConfirmed,
    status,
    modelVersion: AGRICULTURE_MODEL_VERSION,
    sceneId: currentObservation.sceneId,
    observedAt: currentObservation.observedAt,
    cloudCover: currentObservation.cloudCover,
    threshold,
    dataFreshness: freshness,
    observationAgeHours: ageHours === null ? null : round(ageHours, 2),
    observationDate,
  };
}

export function computeRiskScore(historicalScenes: SceneData[], currentScene: SceneData): AnomalyResult {
  if (historicalScenes.length < 3) throw new Error('INSUFFICIENT_BASELINE');
  if (!isFiniteNumber(currentScene.meanReflectance)) throw new Error('INVALID_CURRENT_SCENE');
  const values = historicalScenes.map((scene) => scene.meanReflectance);
  if (values.some((value) => !isFiniteNumber(value))) throw new Error('INVALID_HISTORICAL_SCENE');
  const baselineValue = mean(values as number[]);
  const variance = (values as number[]).reduce((sum, value) => sum + (value - baselineValue) ** 2, 0) / values.length;
  const standardDeviation = Math.sqrt(variance);
  const percent = percentChange(baselineValue, currentScene.meanReflectance);
  const zScore = standardDeviation === 0 ? (currentScene.meanReflectance === baselineValue ? 0 : currentScene.meanReflectance > baselineValue ? 3 : -3) : (currentScene.meanReflectance - baselineValue) / standardDeviation;
  const riskScore = clamp(50 + zScore * 15);
  return { riskScore: round(riskScore, 2), explanation: `Risk ${Math.round(riskScore)} because reflectance ${percent >= 0 ? 'increased' : 'decreased'} by ${Math.abs(round(percent, 2))}% versus the ${values.length}-scene baseline.`, baselineValue: round(baselineValue, 6), currentValue: currentScene.meanReflectance, percentChange: round(percent, 2), zScore: round(zScore, 4), baselineNdvi: null, currentNdvi: null, ndviPercentChange: null, baselineNdre: null, currentNdre: null, ndrePercentChange: null, observationCount: values.length, qualityStatus: 'pass', thresholdCrossed: false, alertConfirmed: false, status: 'ready', modelVersion: 'legacy-reflectance-v1' };
}
