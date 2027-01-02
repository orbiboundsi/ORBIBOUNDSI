import { buildAgricultureSignal, computeRiskScore, DEFAULT_MAX_CLOUD_COVER, FUTURE_OBSERVATION_TOLERANCE_MINUTES, isUsableObservation, observationAgeHours, type AnomalyResult, type DataFreshness, type SceneData } from '@orbibound-ai/anomaly-engine';
import { DEFAULT_WORKER_THRESHOLDS, type AssetUpdatePatch, type ClaimedAsset, type ProcessingOutcome, type SelectedScene, type WorkerDependencies, type WorkerProcessingStatus } from './types.js';

/** Newest usable capture timestamp on record; null when the field has no usable observation. */
function latestUsableObservedAt(observations: SceneData[]): string | null {
  let latest: string | null = null;
  for (const scene of observations) {
    if (!isUsableObservation({ ndvi: scene.ndvi ?? null, ndre: scene.ndre ?? null, cloudCover: scene.cloudCover, isUsable: scene.isUsable === true })) continue;
    const at = scene.observedAt ?? scene.datetime;
    if (latest === null || new Date(at).getTime() > new Date(latest).getTime()) latest = at;
  }
  return latest;
}

function stableErrorCode(error: unknown, fallback: string): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') return error.code;
  return error instanceof Error && error.name.length > 0 ? error.name : fallback;
}

function stableErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'Unknown error';
}

export function assetFreshness(lastUsableObservedAt: string | null, now: Date, maxObservationAgeHours: number): DataFreshness {
  if (lastUsableObservedAt === null) return 'unavailable';
  const age = observationAgeHours(lastUsableObservedAt, now);
  if (age === null) return 'unavailable';
  return age <= maxObservationAgeHours ? 'current' : 'stale';
}

/**
 * Deterministic candidate order: newest capture first. Tie-break for the same timestamp: lower scene ID first.
 */
export function orderCandidates(candidates: SelectedScene[]): SelectedScene[] {
  return [...candidates].sort((a, b) => {
    const aMs = new Date(a.datetime).getTime();
    const bMs = new Date(b.datetime).getTime();
    if (!Number.isNaN(aMs) && !Number.isNaN(bMs) && aMs !== bMs) return bMs - aMs;
    return a.sceneId < b.sceneId ? -1 : a.sceneId > b.sceneId ? 1 : 0;
  });
}

export async function processAsset(asset: ClaimedAsset, dependencies: WorkerDependencies): Promise<ProcessingOutcome> {
  const now = dependencies.now ?? (() => new Date());
  const workerId = dependencies.workerId ?? 'worker';
  const thresholds = dependencies.thresholds ?? DEFAULT_WORKER_THRESHOLDS;
  const started = now().getTime();
  await dependencies.writeLog({ assetId: asset.id, status: 'started' });

  const logDeliveryError = async (event: string, fallbackCode: string, error: unknown, logEntry: { status: 'failed' | 'skipped'; sceneId?: string; bytesRead?: number }): Promise<void> => {
    const code = stableErrorCode(error, fallbackCode);
    const message = stableErrorMessage(error);
    console.error(JSON.stringify({ event, assetId: asset.id, ...(logEntry.sceneId === undefined ? {} : { sceneId: logEntry.sceneId }), code, error: message }));
    try {
      await dependencies.writeLog({ assetId: asset.id, status: logEntry.status, ...(logEntry.sceneId === undefined ? {} : { sceneId: logEntry.sceneId }), ...(logEntry.bytesRead === undefined ? {} : { bytesRead: logEntry.bytesRead }), processingTimeMs: now().getTime() - started, errorCode: code, errorMessage: message });
    } catch (logError: unknown) {
      console.error(JSON.stringify({ event: 'processing_log_write_failed', assetId: asset.id, code: stableErrorCode(logError, 'PROCESSING_LOG_FAILED'), error: stableErrorMessage(logError) }));
    }
  };
  const pendingRetries = async (): Promise<boolean> => {
    if (dependencies.retryPendingAlerts === undefined) return false;
    try {
      const retry = await dependencies.retryPendingAlerts(asset);
      return retry.failed > 0;
    } catch (error: unknown) {
      // Alert delivery isolation: a retry error must not fail satellite processing, but ask for a short retry.
      await logDeliveryError('alert_retry_failed', 'ALERT_RETRY_FAILED', error, { status: 'skipped' });
      return true;
    }
  };
  const schedule = async (success: boolean, nextDelayHours?: number): Promise<void> => {
    const retryPending = await pendingRetries();
    const delay = nextDelayHours ?? (retryPending ? thresholds.shortRetryDelayHours : undefined);
    await dependencies.updateSchedule(asset.id, success, asset.refresh_frequency_days, workerId, now(), delay);
  };

  try {
    const candidates = orderCandidates(await dependencies.fetchMetadata(asset));
    let selected: { scene: SelectedScene; cog: { scene: SceneData; bytesRead: number } } | undefined;
    let duplicates = 0;
    let unusableRecorded = 0;

    for (const candidate of candidates) {
      if (candidate.cloudCover > DEFAULT_MAX_CLOUD_COVER) {
        // Cloudy scene: record it as processed but unusable, without reading band data, then try the next candidate.
        const inserted = await dependencies.recordObservation(asset.id, { sceneId: candidate.sceneId, datetime: candidate.datetime, observedAt: candidate.datetime, meanReflectance: 0, ndvi: null, ndre: null, cloudCover: candidate.cloudCover, isUsable: false });
        if (inserted) unusableRecorded += 1; else duplicates += 1;
        continue;
      }
      const cog = await dependencies.readCog(asset, candidate);
      const agricultureObservation = cog.scene.ndvi !== undefined && cog.scene.ndre !== undefined;
      // Legacy reflectance-only scenes stay on the legacy path. Agriculture scenes must pass the usable gates.
      const usable = agricultureObservation ? isUsableObservation({ ndvi: cog.scene.ndvi ?? null, ndre: cog.scene.ndre ?? null, cloudCover: cog.scene.cloudCover, isUsable: cog.scene.isUsable === true }) : true;
      const inserted = await dependencies.recordObservation(asset.id, cog.scene);
      if (!inserted) { duplicates += 1; continue; }
      if (!usable) { unusableRecorded += 1; continue; }
      selected = { scene: candidate, cog };
      break;
    }

    if (selected === undefined) {
      const history = await dependencies.loadHistory(asset.id);
      const lastUsable = latestUsableObservedAt(history);
      const freshness = assetFreshness(lastUsable, now(), thresholds.maxObservationAgeHours);
      const status: WorkerProcessingStatus = history.length >= 3 ? 'ready' : 'warming_up';
      const isDuplicateOnly = duplicates > 0 && unusableRecorded === 0;
      const errorCode = isDuplicateOnly ? 'OBSERVATION_DUPLICATE' : 'NO_NEW_USABLE_SCENE';
      const detail = isDuplicateOnly
        ? 'Scene was already recorded; baseline was not changed.'
        : `No new usable observation is available. Cloudy or unusable scenes recorded this run: ${unusableRecorded}. Last usable observation: ${lastUsable ?? 'none'}.`;
      // Keep the last known risk score and scene. Only freshness state is updated.
      await dependencies.updateAsset(asset.id, { status, errorMessage: null, dataFreshness: freshness, lastUsableObservedAt: lastUsable });
      await dependencies.writeLog({ assetId: asset.id, status: 'skipped', processingTimeMs: now().getTime() - started, errorCode, errorMessage: detail });
      await schedule(true, thresholds.shortRetryDelayHours);
      return { assetId: asset.id, status, errorCode };
    }

    const cog = selected.cog;
    const history = await dependencies.loadHistory(asset.id);
    const lastUsable = latestUsableObservedAt(history);
    const historicalScenes = history.filter((scene) => scene.sceneId !== cog.scene.sceneId);
    const agricultureObservation = cog.scene.ndvi !== undefined && cog.scene.ndre !== undefined;

    if (agricultureObservation) {
      const evaluatedAt = now();
      const result = buildAgricultureSignal(
        historicalScenes.map((scene) => ({ sceneId: scene.sceneId, observedAt: scene.observedAt ?? scene.datetime, ndvi: scene.ndvi ?? null, ndre: scene.ndre ?? null, cloudCover: scene.cloudCover, isUsable: scene.isUsable === true })),
        { sceneId: cog.scene.sceneId, observedAt: cog.scene.observedAt ?? cog.scene.datetime, ndvi: cog.scene.ndvi ?? null, ndre: cog.scene.ndre ?? null, cloudCover: cog.scene.cloudCover, isUsable: cog.scene.isUsable === true },
        asset.alert_threshold,
        { now: evaluatedAt, maxObservationAgeHours: thresholds.maxObservationAgeHours, baselineWindowDays: thresholds.baselineWindowDays },
      );
      const isCurrent = result.dataFreshness === 'current';
      const freshness = assetFreshness(lastUsable, evaluatedAt, thresholds.maxObservationAgeHours);
      const patch: AssetUpdatePatch = { status: result.status, errorMessage: null, dataFreshness: freshness, lastUsableObservedAt: lastUsable };
      if (isCurrent) {
        patch.riskScore = result.riskScore;
        patch.sceneId = selected.scene.sceneId;
      }
      await dependencies.updateAsset(asset.id, patch);

      const captureDate = result.observationDate ?? '';
      const ageHours = result.observationAgeHours ?? null;
      if (isCurrent) {
        await dependencies.writeLog({
          assetId: asset.id,
          status: result.status === 'ready' ? 'succeeded' : 'skipped',
          sceneId: selected.scene.sceneId,
          bytesRead: cog.bytesRead,
          processingTimeMs: now().getTime() - started,
          riskScore: result.riskScore,
          baselineValue: result.baselineNdvi ?? 0,
          currentValue: result.currentNdvi ?? 0,
          zScore: 0,
          cloudCover: selected.scene.cloudCover,
          ...(result.status === 'ready' ? {} : { errorCode: 'BASELINE_WARMUP', errorMessage: result.explanation }),
        });
        if (dependencies.sendAlert !== undefined && result.alertConfirmed && captureDate !== '') {
          try {
            await dependencies.sendAlert(asset, result, selected.scene.sceneId, captureDate, ageHours);
          } catch (error: unknown) {
            // Alert delivery is isolated from satellite processing, but the failure must be visible.
            await logDeliveryError('alert_delivery_failed', 'ALERT_DELIVERY_FAILED', error, { status: 'failed', sceneId: selected.scene.sceneId, bytesRead: cog.bytesRead });
          }
        }
      } else {
        const observedAtValue = cog.scene.observedAt ?? cog.scene.datetime;
        const observedMs = new Date(observedAtValue).getTime();
        const isFutureTimestamp = !Number.isNaN(observedMs) && observedMs > evaluatedAt.getTime() + FUTURE_OBSERVATION_TOLERANCE_MINUTES * 60_000;
        const futureMessage = `Invalid future observation on ${captureDate}: the capture timestamp is more than ${FUTURE_OBSERVATION_TOLERANCE_MINUTES} minutes ahead of the evaluation clock. No alert was generated.`;
        const invalidTimestampMessage = `Invalid observation timestamp on ${selected.scene.sceneId}: the capture timestamp cannot be parsed. No alert was generated.`;
        const staleMessage = ageHours === null
          ? isFutureTimestamp ? futureMessage : invalidTimestampMessage
          : `Stale observation on ${captureDate}: data age ${ageHours.toFixed(1)} hours exceeds the ${thresholds.maxObservationAgeHours}-hour limit. No alert was generated.`;
        await dependencies.writeLog({
          assetId: asset.id,
          status: 'skipped',
          sceneId: selected.scene.sceneId,
          bytesRead: cog.bytesRead,
          processingTimeMs: now().getTime() - started,
          riskScore: result.riskScore,
          baselineValue: result.baselineNdvi ?? 0,
          currentValue: result.currentNdvi ?? 0,
          zScore: 0,
          cloudCover: selected.scene.cloudCover,
          errorCode: 'STALE_OBSERVATION',
          errorMessage: staleMessage,
        });
      }
      await schedule(true, isCurrent ? undefined : thresholds.shortRetryDelayHours);
      return { assetId: asset.id, status: result.status, result, ...(isCurrent && result.status === 'ready' ? {} : { errorCode: isCurrent ? 'BASELINE_WARMUP' : 'STALE_OBSERVATION' }) };
    }

    // Legacy reflectance-only path (observations without NDVI/NDRE). Kept for existing pilots.
    const legacyObserved = [cog.scene, ...historicalScenes].map((scene) => new Date(scene.observedAt ?? scene.datetime).getTime()).filter((value) => !Number.isNaN(value));
    const legacyLastUsable = legacyObserved.length > 0 ? new Date(Math.max(...legacyObserved)).toISOString() : null;
    const legacyFreshness = assetFreshness(legacyLastUsable, now(), thresholds.maxObservationAgeHours);
    if (historicalScenes.length < 3) {
      await dependencies.updateAsset(asset.id, { status: 'warming_up', sceneId: selected.scene.sceneId, errorMessage: null, dataFreshness: legacyFreshness, lastUsableObservedAt: legacyLastUsable });
      await dependencies.writeLog({ assetId: asset.id, status: 'skipped', sceneId: selected.scene.sceneId, bytesRead: cog.bytesRead, processingTimeMs: now().getTime() - started, currentValue: cog.scene.meanReflectance, cloudCover: selected.scene.cloudCover, errorCode: 'BASELINE_WARMUP', errorMessage: `Baseline warm-up: ${historicalScenes.length + 1} of 3 observations collected.` });
      await schedule(true);
      return { assetId: asset.id, status: 'warming_up', errorCode: 'BASELINE_WARMUP' };
    }
    const result: AnomalyResult = computeRiskScore(historicalScenes, cog.scene);
    await dependencies.updateAsset(asset.id, { riskScore: result.riskScore, status: 'complete', sceneId: selected.scene.sceneId, errorMessage: null, dataFreshness: legacyFreshness, lastUsableObservedAt: legacyLastUsable });
    await dependencies.writeLog({ assetId: asset.id, status: 'succeeded', sceneId: selected.scene.sceneId, bytesRead: cog.bytesRead, processingTimeMs: now().getTime() - started, riskScore: result.riskScore, baselineValue: result.baselineValue, currentValue: result.currentValue, zScore: result.zScore, cloudCover: selected.scene.cloudCover });
    await schedule(true);
    return { assetId: asset.id, status: 'complete', result };
  } catch (error: unknown) {
    const errorCode = stableErrorCode(error, 'WORKER_ERROR');
    const errorMessage = stableErrorMessage(error);
    const patch: AssetUpdatePatch = { status: 'failed', errorMessage };
    // Recompute freshness from the last usable observation so a failing asset does not keep a
    // stale "current" badge past the maximum observation age.
    try {
      const history = await dependencies.loadHistory(asset.id);
      const lastUsable = latestUsableObservedAt(history);
      patch.dataFreshness = assetFreshness(lastUsable, now(), thresholds.maxObservationAgeHours);
      patch.lastUsableObservedAt = lastUsable;
    } catch (freshnessError: unknown) {
      console.error(JSON.stringify({ event: 'freshness_recompute_failed', assetId: asset.id, code: stableErrorCode(freshnessError, 'FRESHNESS_RECOMPUTE_FAILED'), error: stableErrorMessage(freshnessError) }));
    }
    await dependencies.updateAsset(asset.id, patch);
    await dependencies.writeLog({ assetId: asset.id, status: 'failed', processingTimeMs: now().getTime() - started, errorCode, errorMessage });
    await dependencies.updateSchedule(asset.id, false, asset.refresh_frequency_days, workerId, now(), thresholds.shortRetryDelayHours);
    return { assetId: asset.id, status: 'failed', errorCode };
  }
}

export async function processBatch(assets: ClaimedAsset[], dependencies: WorkerDependencies): Promise<ProcessingOutcome[]> {
  const outcomes: ProcessingOutcome[] = [];
  for (const asset of assets) outcomes.push(await processAsset(asset, dependencies));
  return outcomes;
}
