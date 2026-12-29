import { DEFAULT_WORKER_THRESHOLDS, type WorkerConfig, type WorkerThresholds } from './types.js';

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`WORKER_CONFIG_INVALID: ${name} must be a positive integer`);
  return parsed;
}

export function loadWorkerConfig(environment: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const workerId = environment.WORKER_ID?.trim() || `worker-${process.pid}`;
  const stacApiUrl = environment.STAC_API_URL?.trim() || 'https://earth-search.aws.element84.com/v1/search';
  const stacCollection = environment.STAC_COLLECTION?.trim() || 'sentinel-2-l2a';
  return {
    workerId,
    stacApiUrl,
    stacCollection,
    maxAssets: positiveInteger('WORKER_MAX_ASSETS', environment.WORKER_MAX_ASSETS, 50),
    staleAfterMinutes: positiveInteger('WORKER_STALE_AFTER_MINUTES', environment.WORKER_STALE_AFTER_MINUTES, 30),
    maxObservationAgeHours: positiveInteger('MAX_OBSERVATION_AGE_HOURS', environment.MAX_OBSERVATION_AGE_HOURS, DEFAULT_WORKER_THRESHOLDS.maxObservationAgeHours),
    baselineWindowDays: positiveInteger('BASELINE_WINDOW_DAYS', environment.BASELINE_WINDOW_DAYS, DEFAULT_WORKER_THRESHOLDS.baselineWindowDays),
    shortRetryDelayHours: positiveInteger('SHORT_RETRY_DELAY_HOURS', environment.SHORT_RETRY_DELAY_HOURS, DEFAULT_WORKER_THRESHOLDS.shortRetryDelayHours),
    alertEmailRetryWindowHours: positiveInteger('ALERT_EMAIL_RETRY_WINDOW_HOURS', environment.ALERT_EMAIL_RETRY_WINDOW_HOURS, DEFAULT_WORKER_THRESHOLDS.alertEmailRetryWindowHours),
    stacCandidateLimit: positiveInteger('STAC_CANDIDATE_LIMIT', environment.STAC_CANDIDATE_LIMIT, DEFAULT_WORKER_THRESHOLDS.stacCandidateLimit),
  };
}

export function workerThresholds(config: WorkerConfig): WorkerThresholds {
  return {
    maxObservationAgeHours: config.maxObservationAgeHours,
    baselineWindowDays: config.baselineWindowDays,
    shortRetryDelayHours: config.shortRetryDelayHours,
    alertEmailRetryWindowHours: config.alertEmailRetryWindowHours,
    stacCandidateLimit: config.stacCandidateLimit,
  };
}
