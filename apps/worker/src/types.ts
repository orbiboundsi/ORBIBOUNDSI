import type { MonitoredAsset } from '@orbibound-ai/database';
import type { AnomalyResult, DataFreshness, SceneData } from '@orbibound-ai/anomaly-engine';

export type WorkerProcessingStatus = 'warming_up' | 'ready' | 'complete' | 'failed';
export type { DataFreshness };

export interface ClaimedAsset extends Pick<MonitoredAsset, 'id' | 'asset_name' | 'geo_boundary' | 'refresh_frequency_days' | 'alert_threshold'> {
  user_id: string;
}

export interface SelectedScene {
  sceneId: string;
  datetime: string;
  cloudCover: number;
  redHref: string;
  nirHref: string;
  redEdgeHref?: string;
}

/** Approved initial defaults. Each value is configurable through the matching environment variable. */
export interface WorkerThresholds {
  maxObservationAgeHours: number;
  baselineWindowDays: number;
  shortRetryDelayHours: number;
  alertEmailRetryWindowHours: number;
  stacCandidateLimit: number;
}

export const DEFAULT_WORKER_THRESHOLDS: WorkerThresholds = {
  maxObservationAgeHours: 144,
  baselineWindowDays: 90,
  shortRetryDelayHours: 24,
  alertEmailRetryWindowHours: 48,
  stacCandidateLimit: 20,
};

export interface AssetUpdatePatch {
  riskScore?: number;
  status: WorkerProcessingStatus;
  sceneId?: string;
  errorMessage?: string | null;
  dataFreshness?: DataFreshness;
  lastUsableObservedAt?: string | null;
}

export interface PendingAlertRetryResult {
  attempted: number;
  delivered: number;
  failed: number;
}

export interface WorkerDependencies {
  now?: () => Date;
  workerId?: string;
  maxAssets?: number;
  stacApiUrl: string;
  stacCollection?: string;
  thresholds?: WorkerThresholds;
  /** Returns unrecorded candidate scenes inside the freshness window. The processor orders them newest first. */
  fetchMetadata: (asset: ClaimedAsset) => Promise<SelectedScene[]>;
  readCog: (asset: ClaimedAsset, scene: SelectedScene) => Promise<{ scene: SceneData; bytesRead: number }>;
  loadHistory: (assetId: string) => Promise<SceneData[]>;
  recordObservation: (assetId: string, scene: SceneData) => Promise<boolean>;
  updateAsset: (assetId: string, patch: AssetUpdatePatch) => Promise<void>;
  writeLog: (entry: ProcessingLogEntry) => Promise<void>;
  updateSchedule: (assetId: string, success: boolean, refreshDays: number, workerId: string, now: Date, nextDelayHours?: number) => Promise<void>;
  sendAlert?: (asset: ClaimedAsset, result: AnomalyResult, sceneId: string, observationDate: string, observationAgeHours: number | null) => Promise<void>;
  retryPendingAlerts?: (asset: ClaimedAsset) => Promise<PendingAlertRetryResult>;
  /** Cross-asset sweep of pending or failed alert emails, run once at the start of each worker run. */
  sweepPendingAlertEmails?: () => Promise<PendingAlertRetryResult>;
}

export interface ProcessingLogEntry {
  assetId: string;
  status: 'started' | 'succeeded' | 'failed' | 'skipped';
  sceneId?: string;
  bytesRead?: number;
  processingTimeMs?: number;
  riskScore?: number;
  baselineValue?: number;
  currentValue?: number;
  zScore?: number;
  cloudCover?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface ProcessingOutcome {
  assetId: string;
  status: WorkerProcessingStatus;
  result?: AnomalyResult;
  errorCode?: string;
}

export interface WorkerRunSummary {
  runId: string;
  workerId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  claimedCount: number;
  completedCount: number;
  failedCount: number;
  skippedCount: number;
}

export interface WorkerConfig extends WorkerThresholds {
  workerId: string;
  stacApiUrl: string;
  stacCollection: string;
  maxAssets: number;
  staleAfterMinutes: number;
}
