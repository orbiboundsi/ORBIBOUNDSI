import { findBandAsset, fetchSatelliteMetadata } from '@orbibound-ai/stac-fetcher';
import { readCogWindow } from '@orbibound-ai/cog-reader';
import { DEFAULT_ALERT_EMAIL_RETRY_WINDOW_HOURS, retryPendingAlerts as retryAlertDeliveries, sendAlert, SmtpSender, WebhookSender, type AlertConfig, type AlertHistoryRepository, type AlertSender, type EmailDeliveryOutcome, type SendAlertOptions } from '@orbibound-ai/alert-service';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@orbibound-ai/database';
import { claimDueAssets, createAlertHistoryRepository, loadObservations, loadRecordedSceneIds, recordObservation, updateAsset, updateSchedule, writeProcessingLog } from './repository.js';
import { processBatch } from './processor.js';
import { DEFAULT_WORKER_THRESHOLDS, type ClaimedAsset, type WorkerDependencies, type WorkerRunSummary, type WorkerThresholds } from './types.js';
import { createRunSummary, logRunSummary } from './runner.js';

type WorkerClient = SupabaseClient<Database>;
interface Polygon { type: 'Polygon'; coordinates: number[][][] }

const NO_NEW_SCENES = 'STAC_NO_SCENES';

class CompositeAlertSender implements AlertSender {
  public constructor(private readonly webhook: WebhookSender, private readonly smtp?: SmtpSender) {}
  public async send(event: Parameters<AlertSender['send']>[0], config: AlertConfig): Promise<{ webhookDelivered: boolean; emailSent: boolean; webhookError: string | null; emailError: string | null; emailMessageId: string | null }> {
    const webhookResult = await this.webhook.send(event, config);
    const emailResult: EmailDeliveryOutcome = this.smtp === undefined ? { emailSent: false, emailError: null, emailMessageId: null } : await this.smtp.sendEmail(event, config);
    return { webhookDelivered: webhookResult.webhookDelivered, emailSent: emailResult.emailSent, webhookError: webhookResult.webhookError, emailError: emailResult.emailError, emailMessageId: emailResult.emailMessageId };
  }
  public async sendEmail(event: Parameters<AlertSender['send']>[0], config: AlertConfig): Promise<EmailDeliveryOutcome> {
    if (this.smtp === undefined) return { emailSent: false, emailError: null, emailMessageId: null };
    return this.smtp.sendEmail(event, config);
  }
}

function alertConfig(): AlertConfig {
  const webhookUrl = process.env.ALERT_WEBHOOK_URL;
  const recipients = (process.env.ALERT_EMAIL_RECIPIENTS ?? '').split(',').map((item) => item.trim()).filter((item) => item.length > 0);
  const config: AlertConfig = { webhookEnabled: webhookUrl !== undefined && webhookUrl.length > 0, emailEnabled: recipients.length > 0, emailRecipients: recipients };
  if (webhookUrl !== undefined && webhookUrl.length > 0) config.webhookUrl = webhookUrl;
  return config;
}

function polygon(value: unknown): Polygon {
  if (typeof value !== 'object' || value === null || (value as { type?: unknown }).type !== 'Polygon') throw new Error('INVALID_GEOMETRY');
  return value as Polygon;
}

function bbox(value: unknown): { minLng: number; minLat: number; maxLng: number; maxLat: number } {
  const points = polygon(value).coordinates[0] ?? [];
  const lngs = points.map((point) => point[0] ?? 0);
  const lats = points.map((point) => point[1] ?? 0);
  return { minLng: Math.min(...lngs), minLat: Math.min(...lats), maxLng: Math.max(...lngs), maxLat: Math.max(...lats) };
}

export function createDependencies(client: WorkerClient, apiUrl: string, collection = 'sentinel-2-l2a', workerId?: string, thresholds: WorkerThresholds = DEFAULT_WORKER_THRESHOLDS): WorkerDependencies {
  const id = workerId ?? `worker-${process.pid}`;
  const smtp = process.env.SMTP_HOST !== undefined && process.env.SMTP_USER !== undefined && process.env.SMTP_PASSWORD !== undefined && process.env.SMTP_FROM !== undefined
    ? new SmtpSender({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? '587'), secure: process.env.SMTP_PORT === '465', user: process.env.SMTP_USER, password: process.env.SMTP_PASSWORD, from: process.env.SMTP_FROM })
    : undefined;
  const sender = new CompositeAlertSender(new WebhookSender(), smtp);
  const history: AlertHistoryRepository = createAlertHistoryRepository(client);
  return {
    workerId: id,
    stacApiUrl: apiUrl,
    stacCollection: collection,
    thresholds,
    fetchMetadata: async (asset: ClaimedAsset) => {
      // Newest-first search over the freshness window. The candidate pool is larger than one scene.
      const result = await fetchSatelliteMetadata(
        { bbox: bbox(asset.geo_boundary), maxAgeHours: thresholds.maxObservationAgeHours, maxCloudCover: 80, limit: thresholds.stacCandidateLimit, sortOrder: 'newest' },
        { apiUrl, collection },
      );
      // Exclude every processed scene, usable or unusable, so a recorded cloudy scene is not selected again.
      const recorded = await loadRecordedSceneIds(client, asset.id);
      const candidates = (result?.scenes ?? []).filter((scene) => !recorded.has(scene.id)).map((scene) => {
        const selected: { sceneId: string; datetime: string; cloudCover: number; redHref: string; nirHref: string; redEdgeHref?: string } = {
          sceneId: scene.id,
          datetime: scene.datetime,
          cloudCover: scene.cloudCover,
          redHref: findBandAsset(scene, 'red').href,
          nirHref: findBandAsset(scene, 'nir').href,
        };
        const redEdge = findBandAsset(scene, 'redEdge');
        selected.redEdgeHref = redEdge.href;
        return selected;
      });
      if (candidates.length === 0) throw Object.assign(new Error(NO_NEW_SCENES), { code: NO_NEW_SCENES });
      return candidates;
    },
    readCog: async (asset, scene) => {
      const cog = await readCogWindow({ url: scene.redHref, polygon: polygon(asset.geo_boundary) }, { url: scene.nirHref, polygon: polygon(asset.geo_boundary) }, scene.redEdgeHref === undefined ? undefined : { url: scene.redEdgeHref, polygon: polygon(asset.geo_boundary) });
      return { bytesRead: cog.bytesRead, scene: { sceneId: scene.sceneId, datetime: scene.datetime, observedAt: scene.datetime, cloudCover: scene.cloudCover, meanReflectance: cog.meanReflectance, ndvi: cog.ndvi, ndre: cog.ndre, isUsable: cog.ndvi !== null && cog.ndre !== null && scene.cloudCover <= 20 } };
    },
    loadHistory: (assetId: string) => loadObservations(client, assetId),
    recordObservation: (assetId, scene) => recordObservation(client, assetId, scene),
    updateAsset: (assetId, patch) => updateAsset(client, assetId, patch),
    writeLog: (entry) => writeProcessingLog(client, entry),
    updateSchedule: (assetId, success, refreshDays, worker, now, nextDelayHours) => updateSchedule(client, assetId, success, refreshDays, worker, now, nextDelayHours),
    sendAlert: async (asset, result, sceneId, observationDate, observationAgeHours) => {
      const config = alertConfig();
      const options: SendAlertOptions = { observationDate, observationAgeHours, leaseMinutes: 5 };
      if (result.observedAt !== undefined) options.observedAt = result.observedAt;
      await sendAlert(
        { id: asset.id, assetName: asset.asset_name, threshold: asset.alert_threshold },
        result,
        sceneId,
        config,
        sender,
        history,
        new Date(),
        options,
      );
    },
    retryPendingAlerts: async (asset) => {
      const config = alertConfig();
      return retryAlertDeliveries(
        { id: asset.id, assetName: asset.asset_name, threshold: asset.alert_threshold },
        config,
        sender,
        history,
        { now: new Date(), emailRetryWindowHours: thresholds.alertEmailRetryWindowHours ?? DEFAULT_ALERT_EMAIL_RETRY_WINDOW_HOURS, leaseMinutes: 5 },
      );
    },
  };
}

export async function claimAndProcess(client: WorkerClient, apiUrl: string, collection = 'sentinel-2-l2a', workerId?: string, maxAssets = 50, staleAfterMinutes = 30, thresholds: WorkerThresholds = DEFAULT_WORKER_THRESHOLDS): Promise<WorkerRunSummary> {
  const startedAt = new Date();
  const id = workerId ?? `worker-${process.pid}`;
  const assets = await claimDueAssets(client, id, maxAssets, staleAfterMinutes);
  const dependencies = createDependencies(client, apiUrl, collection, id, thresholds);
  const outcomes = await processBatch(assets, dependencies);
  const summary = createRunSummary(id, startedAt, new Date(), assets.length, outcomes);
  logRunSummary(summary);
  return summary;
}
