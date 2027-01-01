import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database, MonitoredAsset } from '@orbibound-ai/database';
import type { SceneData } from '@orbibound-ai/anomaly-engine';
import type { AlertAsset, AlertDeliveryUpdate, AlertDetectionInput, AlertHistoryRepository, AlertHistoryRow, EmailDeliveryStatus, PendingAlertEmail } from '@orbibound-ai/alert-service';
import type { AssetUpdatePatch, ClaimedAsset, ProcessingLogEntry } from './types.js';

type Client = SupabaseClient<Database>;
interface RpcClient { rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string; code?: string } | null }> }
interface ObservationRow { scene_id: string; scene_datetime: string; observed_at: string; mean_reflectance: number; ndvi: number | null; ndre: number | null; cloud_cover: number; is_usable: boolean }
interface ClaimedAssetRow { asset_id: string; user_id: string; asset_name: string; geo_boundary: unknown; refresh_frequency_days: number; alert_threshold: number; locked_by: string }
interface AlertHistoryDbRow {
  id: string; asset_id: string; scene_id: string; observation_date: string | null; observed_at: string | null;
  risk_score: number; threshold: number; explanation: string; dedupe_key: string; triggered_at: string;
  webhook_delivered: boolean; webhook_error: string | null; webhook_delivered_at: string | null; email_sent: boolean; email_error: string | null;
  email_status: string; email_attempts: number; last_email_attempt_at: string | null; email_sent_at: string | null; email_message_id: string | null;
}

export function createWorkerClient(): Client {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url === undefined || key === undefined) throw new Error('SUPABASE_WORKER_ENV_MISSING');
  return createClient<Database>(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function claimDueAssets(client: Client, workerId: string, maxAssets = 50, staleAfterMinutes = 30): Promise<ClaimedAsset[]> {
  const rpc = client as unknown as RpcClient;
  const { data, error } = await rpc.rpc('claim_due_asset_schedules', { p_worker_id: workerId, p_limit: maxAssets, p_stale_after: `${staleAfterMinutes} minutes` });
  if (error) throw new Error(`CLAIM_ERROR: ${error.message}`);
  return Array.isArray(data) ? data.map((row: unknown) => {
    const claimed = row as ClaimedAssetRow;
    return { id: claimed.asset_id, user_id: claimed.user_id, asset_name: claimed.asset_name, geo_boundary: claimed.geo_boundary, refresh_frequency_days: claimed.refresh_frequency_days, alert_threshold: claimed.alert_threshold };
  }) : [];
}

/**
 * Records a satellite scene as processed. Cloudy/unusable scenes are stored with is_usable = false.
 * They are excluded from the usable baseline and from future candidate selection.
 */
export async function recordObservation(client: Client, assetId: string, scene: SceneData): Promise<boolean> {
  const { data, error } = await client.from('asset_observations').upsert({
    asset_id: assetId,
    scene_id: scene.sceneId,
    scene_datetime: scene.datetime,
    observed_at: scene.observedAt ?? scene.datetime,
    mean_reflectance: scene.meanReflectance ?? 0,
    ndvi: scene.ndvi ?? null,
    ndre: scene.ndre ?? null,
    cloud_cover: scene.cloudCover,
    is_usable: scene.isUsable === true && scene.ndvi !== null && scene.ndvi !== undefined && scene.ndre !== null && scene.ndre !== undefined,
  }, { onConflict: 'asset_id,scene_id', ignoreDuplicates: true }).select('id').maybeSingle();
  if (error) throw error;
  return data !== null;
}

/**
 * Usable observations only. These feed the baseline and the stored last-usable observation.
 * Load the newest 100 rows, then return them oldest-first so callers keep a stable order.
 */
export async function loadObservations(client: Client, assetId: string): Promise<SceneData[]> {
  const { data, error } = await client.from('asset_observations').select('scene_id,scene_datetime,observed_at,mean_reflectance,ndvi,ndre,cloud_cover,is_usable').eq('asset_id', assetId).eq('is_usable', true).order('scene_datetime', { ascending: false }).limit(100);
  if (error) throw error;
  return (data as ObservationRow[]).map((row) => ({ sceneId: row.scene_id, datetime: row.scene_datetime, observedAt: row.observed_at, meanReflectance: row.mean_reflectance, ndvi: row.ndvi, ndre: row.ndre, cloudCover: row.cloud_cover, isUsable: row.is_usable })).reverse();
}

/** Every processed scene ID for the asset, usable or unusable, so recorded cloudy scenes are not selected again. */
export async function loadRecordedSceneIds(client: Client, assetId: string): Promise<Set<string>> {
  const { data, error } = await client.from('asset_observations').select('scene_id').eq('asset_id', assetId);
  if (error) throw error;
  return new Set((data as Array<{ scene_id: string }>).map((row) => row.scene_id));
}

export async function updateAsset(client: Client, assetId: string, patch: AssetUpdatePatch): Promise<void> {
  // data_freshness and last_usable_observed_at come from migration 20261229120000. The generated
  // database types stay unchanged until codegen runs against a migrated database, so this narrow
  // cast carries the two new columns.
  const values: Record<string, unknown> = {
    processing_status: patch.status,
    last_processed_at: patch.status === 'failed' ? null : new Date().toISOString(),
    last_error_at: patch.status === 'failed' ? new Date().toISOString() : null,
    last_error_message: patch.errorMessage ?? null,
  };
  // Omitted fields keep their stored value. This preserves the last known risk score and scene
  // when no current usable observation is available.
  if (patch.riskScore !== undefined) values.risk_score = patch.riskScore;
  if (patch.sceneId !== undefined) values.last_scene_id = patch.sceneId;
  if (patch.dataFreshness !== undefined) values.data_freshness = patch.dataFreshness;
  if (patch.lastUsableObservedAt !== undefined) values.last_usable_observed_at = patch.lastUsableObservedAt;
  const { error } = await client.from('monitored_assets').update(values as unknown as Database['public']['Tables']['monitored_assets']['Update']).eq('id', assetId);
  if (error) throw error;
}

export async function writeProcessingLog(client: Client, entry: ProcessingLogEntry): Promise<void> {
  const { error } = await client.from('processing_logs').insert({ asset_id: entry.assetId, status: entry.status, scene_id: entry.sceneId ?? null, bytes_read: entry.bytesRead ?? null, processing_time_ms: entry.processingTimeMs ?? null, risk_score: entry.riskScore ?? null, baseline_value: entry.baselineValue ?? null, current_value: entry.currentValue ?? null, z_score: entry.zScore ?? null, cloud_cover: entry.cloudCover ?? null, error_code: entry.errorCode ?? null, error_message: entry.errorMessage ?? null });
  if (error) throw error;
}

/** Pure schedule math so the short retry delay can be tested without a database. */
export function nextRunAt(now: Date, refreshDays: number, nextDelayHours: number | undefined, jitterMs: number): Date {
  const baseMs = nextDelayHours !== undefined ? nextDelayHours * 3_600_000 : refreshDays * 86_400_000;
  return new Date(now.getTime() + baseMs + jitterMs);
}

export async function updateSchedule(client: Client, assetId: string, success: boolean, refreshDays: number, workerId: string, now: Date, nextDelayHours?: number): Promise<void> {
  const { data: current, error: readError } = await client.from('asset_schedules').select('run_count,failure_count').eq('asset_id', assetId).eq('locked_by', workerId).maybeSingle();
  if (readError) throw readError;
  const jitter = Math.floor(Math.random() * 3 * 60 * 60 * 1000);
  const next = nextRunAt(now, refreshDays, nextDelayHours, jitter).toISOString();
  const { error } = await client.from('asset_schedules').update({ next_run_at: next, last_run_at: now.toISOString(), run_count: (current?.run_count ?? 0) + (success ? 1 : 0), failure_count: (current?.failure_count ?? 0) + (success ? 0 : 1), locked_at: null, locked_by: null }).eq('asset_id', assetId).eq('locked_by', workerId);
  if (error) throw error;
}

function mapAlertRow(row: AlertHistoryDbRow): AlertHistoryRow {
  return {
    id: row.id,
    assetId: row.asset_id,
    sceneId: row.scene_id,
    observationDate: row.observation_date,
    observedAt: row.observed_at,
    riskScore: Number(row.risk_score),
    threshold: Number(row.threshold),
    explanation: row.explanation,
    dedupeKey: row.dedupe_key,
    triggeredAt: row.triggered_at,
    webhookDelivered: row.webhook_delivered,
    webhookError: row.webhook_error,
    webhookDeliveredAt: row.webhook_delivered_at,
    emailSent: row.email_sent,
    emailError: row.email_error,
    emailStatus: row.email_status as EmailDeliveryStatus,
    emailAttempts: row.email_attempts,
    lastEmailAttemptAt: row.last_email_attempt_at,
    emailSentAt: row.email_sent_at,
    emailMessageId: row.email_message_id,
  };
}

/**
 * Alert history repository. Detection is one row per (asset_id, observation_date), enforced by the
 * unique index. Email delivery state lives on the same row and is claimed with a leased RPC.
 */
export function createAlertHistoryRepository(client: Client): AlertHistoryRepository {
  // Alert delivery columns come from migration 20261229120000. The generated database types stay
  // unchanged until codegen runs against a migrated database, so alert_history uses an untyped client.
  const alerts = client as unknown as SupabaseClient;
  return {
    createPending: async (entry: AlertDetectionInput): Promise<AlertHistoryRow | null> => {
      const values: Record<string, unknown> = {
        asset_id: entry.assetId,
        scene_id: entry.sceneId,
        observation_date: entry.observationDate,
        observed_at: entry.observedAt,
        risk_score: entry.riskScore,
        threshold: entry.threshold,
        explanation: entry.explanation,
        dedupe_key: entry.dedupeKey,
        triggered_at: entry.triggeredAt,
        webhook_delivered: false,
        webhook_delivered_at: null,
        email_sent: false,
        email_error: null,
        email_status: 'pending',
        email_attempts: 0,
        last_email_attempt_at: null,
        email_sent_at: null,
        email_message_id: null,
      };
      const { data, error } = await alerts.from('alert_history').insert(values).select('*').maybeSingle();
      if (error) {
        // 23505 = unique_violation on (asset_id, observation_date) or dedupe_key: another worker or scene won the claim.
        if (error.code === '23505') return null;
        throw error;
      }
      return data === null ? null : mapAlertRow(data as AlertHistoryDbRow);
    },
    findByDate: async (assetId: string, observationDate: string): Promise<AlertHistoryRow | null> => {
      const { data, error } = await alerts.from('alert_history').select('*').eq('asset_id', assetId).eq('observation_date', observationDate).limit(1).maybeSingle();
      if (error) throw error;
      return data === null ? null : mapAlertRow(data as AlertHistoryDbRow);
    },
    claimEmailAttempt: async (id: string, leaseMinutes: number): Promise<AlertHistoryRow | null> => {
      const rpc = client as unknown as RpcClient;
      const { data, error } = await rpc.rpc('claim_alert_email_attempt', { p_alert_id: id, p_lease: `${leaseMinutes} minutes` });
      if (error) throw error;
      const rows = Array.isArray(data) ? data : [];
      return rows.length === 0 ? null : mapAlertRow(rows[0] as AlertHistoryDbRow);
    },
    updateDelivery: async (id: string, update: AlertDeliveryUpdate): Promise<void> => {
      // last_email_attempt_at is written by claim_alert_email_attempt with database time. This update
      // is fenced on the attempt number returned by that claim, so a worker whose lease expired
      // cannot overwrite a newer delivery result.
      const values: Record<string, unknown> = {
        email_sent: update.emailSent,
        email_error: update.emailError,
        email_message_id: update.emailMessageId,
        email_status: update.emailStatus,
        email_sent_at: update.emailSentAt,
      };
      if (update.webhookDelivered !== undefined) values.webhook_delivered = update.webhookDelivered;
      if (update.webhookError !== undefined) values.webhook_error = update.webhookError;
      if (update.webhookDeliveredAt !== undefined) values.webhook_delivered_at = update.webhookDeliveredAt;
      const { data, error } = await alerts.from('alert_history').update(values).eq('id', id).eq('email_attempts', update.expectedAttempts).select('id');
      if (error) throw error;
      if (!Array.isArray(data) || data.length === 0) throw Object.assign(new Error('ALERT_DELIVERY_FENCED: the email attempt lease was lost before the result was saved'), { code: 'ALERT_DELIVERY_FENCED' });
    },
    listPendingEmail: async (assetId: string, since: Date): Promise<AlertHistoryRow[]> => {
      const { data, error } = await alerts.from('alert_history').select('*').eq('asset_id', assetId).eq('email_sent', false).in('email_status', ['pending', 'failed']).gte('triggered_at', since.toISOString()).order('triggered_at', { ascending: true });
      if (error) throw error;
      return (data as AlertHistoryDbRow[]).map(mapAlertRow);
    },
    listPendingEmailAll: async (since: Date): Promise<PendingAlertEmail[]> => {
      const { data, error } = await alerts.from('alert_history').select('*').eq('email_sent', false).in('email_status', ['pending', 'failed']).gte('triggered_at', since.toISOString()).order('triggered_at', { ascending: true });
      if (error) throw error;
      const rows = (data as AlertHistoryDbRow[]).map(mapAlertRow);
      if (rows.length === 0) return [];
      const assetIds = [...new Set(rows.map((row) => row.assetId))];
      const { data: assetData, error: assetError } = await client.from('monitored_assets').select('id,asset_name,alert_threshold').in('id', assetIds);
      if (assetError) throw assetError;
      const assets = new Map<string, AlertAsset>((assetData as Array<{ id: string; asset_name: string; alert_threshold: number }>).map((asset) => [asset.id, { id: asset.id, assetName: asset.asset_name, threshold: Number(asset.alert_threshold) }]));
      return rows.flatMap((row) => {
        const asset = assets.get(row.assetId);
        return asset === undefined ? [] : [{ asset, row }];
      });
    },
  };
}

export type { MonitoredAsset };
