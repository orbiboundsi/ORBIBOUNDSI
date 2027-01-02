import { observationAgeHours, observationDateUtc } from '@orbibound-ai/anomaly-engine';
import type { AnomalyResult } from '@orbibound-ai/anomaly-engine';
import { AlertError } from './types.js';
import type { AlertAsset, AlertConfig, AlertDeliveryResult, AlertEvent, AlertSender, AlertSenderResult, EmailDeliveryStatus } from './types.js';

/** Proposed default email retry window. Configurable through ALERT_EMAIL_RETRY_WINDOW_HOURS. */
export const DEFAULT_ALERT_EMAIL_RETRY_WINDOW_HOURS = 48;
/** Delivery lease: a claimed email attempt is not picked up by another worker for this long. */
export const DEFAULT_EMAIL_RETRY_LEASE_MINUTES = 5;

/** Detection record written once per field and UTC observation date. Delivery state is stored on the same row. */
export interface AlertDetectionInput {
  assetId: string;
  sceneId: string;
  observationDate: string;
  observedAt: string | null;
  riskScore: number;
  threshold: number;
  explanation: string;
  dedupeKey: string;
  triggeredAt: string;
}

export interface AlertHistoryRow {
  id: string;
  assetId: string;
  sceneId: string;
  observationDate: string | null;
  observedAt: string | null;
  riskScore: number;
  threshold: number;
  explanation: string;
  dedupeKey: string;
  triggeredAt: string;
  webhookDelivered: boolean;
  webhookError: string | null;
  webhookDeliveredAt: string | null;
  emailSent: boolean;
  emailError: string | null;
  emailStatus: EmailDeliveryStatus;
  emailAttempts: number;
  lastEmailAttemptAt: string | null;
  emailSentAt: string | null;
  emailMessageId: string | null;
}

export interface AlertDeliveryUpdate {
  webhookDelivered?: boolean;
  webhookError?: string | null;
  webhookDeliveredAt?: string | null;
  emailSent: boolean;
  emailError: string | null;
  emailMessageId: string | null;
  emailStatus: EmailDeliveryStatus;
  attemptedAt: string;
  emailSentAt: string | null;
  /** Attempt number returned by claimEmailAttempt. The update is applied only if the row still holds this attempt. */
  expectedAttempts: number;
}

/** A pending alert email joined with the asset needed to render the retry message. */
export interface PendingAlertEmail {
  asset: AlertAsset;
  row: AlertHistoryRow;
}

export interface AlertHistoryRepository {
  /** Atomically insert a pending detection row. Returns null when the field/observation-date pair is already claimed. */
  createPending(entry: AlertDetectionInput): Promise<AlertHistoryRow | null>;
  findByDate(assetId: string, observationDate: string): Promise<AlertHistoryRow | null>;
  /** Atomically lease one email delivery attempt. Returns null when another worker holds the lease or delivery is final. */
  claimEmailAttempt(id: string, leaseMinutes: number): Promise<AlertHistoryRow | null>;
  updateDelivery(id: string, update: AlertDeliveryUpdate): Promise<void>;
  /** Rows whose email delivery is still pending or failed and was first detected at or after `since`. */
  listPendingEmail(assetId: string, since: Date): Promise<AlertHistoryRow[]>;
  /** Pending or failed email rows across all assets, first detected at or after `since`. */
  listPendingEmailAll(since: Date): Promise<PendingAlertEmail[]>;
}

export interface SendAlertOptions {
  observationDate?: string;
  observedAt?: string;
  observationAgeHours?: number | null;
  leaseMinutes?: number;
}

export interface RetryPendingAlertsOptions {
  now?: Date;
  emailRetryWindowHours?: number;
  leaseMinutes?: number;
  /** Called for each row that fails during a cross-asset sweep. Errors are not rethrown by the sweep. */
  onError?: (error: unknown, pending: PendingAlertEmail) => void;
}

export interface RetryPendingAlertsResult {
  attempted: number;
  delivered: number;
  failed: number;
}

function failedResult(dedupeKey: string, existing: AlertHistoryRow | null): AlertDeliveryResult {
  return {
    duplicate: true,
    webhookDelivered: existing?.webhookDelivered ?? false,
    emailSent: existing?.emailSent ?? false,
    webhookError: existing?.webhookError ?? null,
    emailError: existing?.emailError ?? null,
    emailMessageId: existing?.emailMessageId ?? null,
    emailStatus: existing?.emailStatus ?? null,
    dedupeKey,
    alertId: existing?.id ?? null,
  };
}

/**
 * Detect and deliver one alert. A unique (asset_id, observation_date) claim decides which caller
 * creates the alert row. Only that caller sends the first delivery attempt. Duplicate detections for
 * the same field and UTC observation date (for example a second tile on the same day, or a changed
 * threshold) return `duplicate: true` and send nothing.
 */
function isValidObservationDate(value: string | null | undefined): value is string {
  if (value === null || value === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export async function sendAlert(asset: AlertAsset, result: AnomalyResult, sceneId: string, config: AlertConfig, sender: AlertSender, history: AlertHistoryRepository, now = new Date(), options: SendAlertOptions = {}): Promise<AlertDeliveryResult> {
  const observationDate = options.observationDate ?? result.observationDate ?? observationDateUtc(now);
  if (!isValidObservationDate(observationDate)) throw new AlertError('ALERT_INVALID_OBSERVATION_DATE', 'Observation date must be a valid UTC date (YYYY-MM-DD)');
  const dedupeKey = `${asset.id}:${observationDate}`;
  if (result.riskScore < asset.threshold) return { duplicate: false, webhookDelivered: false, emailSent: false, webhookError: null, emailError: null, emailMessageId: null, emailStatus: null, dedupeKey, alertId: null };

  const observedAt = options.observedAt ?? null;
  const created = await history.createPending({ assetId: asset.id, sceneId, observationDate, observedAt, riskScore: result.riskScore, threshold: asset.threshold, explanation: result.explanation, dedupeKey, triggeredAt: now.toISOString() });
  if (created === null) return failedResult(dedupeKey, await history.findByDate(asset.id, observationDate));

  const claimed = await history.claimEmailAttempt(created.id, options.leaseMinutes ?? DEFAULT_EMAIL_RETRY_LEASE_MINUTES);
  if (claimed === null) return failedResult(dedupeKey, created);

  const ageHours = options.observationAgeHours !== undefined ? options.observationAgeHours : observedAt === null ? null : observationAgeHours(observedAt, now);
  const event: AlertEvent = {
    asset,
    result: { riskScore: result.riskScore, explanation: result.explanation },
    sceneId,
    observationDate,
    observationAgeHours: ageHours,
    triggeredAt: now.toISOString(),
  };
  let delivery: AlertSenderResult;
  try {
    delivery = await sender.send(event, config);
  } catch (error: unknown) {
    // A webhook can be delivered before the email channel throws (for example missing SMTP
    // settings). Persist that real webhook state, then rethrow the delivery error.
    if (error instanceof AlertError && error.webhookState !== undefined) {
      const webhookState = error.webhookState;
      await history.updateDelivery(created.id, {
        webhookDelivered: webhookState.webhookDelivered,
        webhookError: webhookState.webhookError,
        webhookDeliveredAt: webhookState.webhookDelivered ? now.toISOString() : null,
        emailSent: false,
        emailError: null,
        emailMessageId: null,
        emailStatus: 'pending',
        attemptedAt: now.toISOString(),
        emailSentAt: null,
        expectedAttempts: claimed.emailAttempts,
      });
    }
    throw error;
  }
  const emailStatus: EmailDeliveryStatus = delivery.emailSent ? 'sent' : config.emailEnabled ? 'failed' : 'skipped';
  await history.updateDelivery(created.id, {
    webhookDelivered: delivery.webhookDelivered,
    webhookError: delivery.webhookError,
    webhookDeliveredAt: delivery.webhookDelivered ? now.toISOString() : null,
    emailSent: delivery.emailSent,
    emailError: delivery.emailError,
    emailMessageId: delivery.emailMessageId,
    emailStatus,
    attemptedAt: now.toISOString(),
    emailSentAt: delivery.emailSent ? now.toISOString() : null,
    expectedAttempts: claimed.emailAttempts,
  });
  return {
    duplicate: false,
    webhookDelivered: delivery.webhookDelivered,
    emailSent: delivery.emailSent,
    webhookError: delivery.webhookError,
    emailError: delivery.emailError,
    emailMessageId: delivery.emailMessageId,
    emailStatus,
    dedupeKey,
    alertId: created.id,
  };
}

async function sendEmailOnly(sender: AlertSender, event: AlertEvent, config: AlertConfig): Promise<{ emailSent: boolean; emailError: string | null; emailMessageId: string | null }> {
  if (sender.sendEmail !== undefined) return sender.sendEmail(event, config);
  const result = await sender.send(event, config);
  return { emailSent: result.emailSent, emailError: result.emailError, emailMessageId: result.emailMessageId };
}

type RetryOutcome = 'skipped' | 'delivered' | 'failed';
interface RetryRowResult {
  outcome: RetryOutcome;
  error?: unknown;
}

async function retryPendingRow(pending: PendingAlertEmail, config: AlertConfig, sender: AlertSender, history: AlertHistoryRepository, now: Date, leaseMinutes: number): Promise<RetryRowResult> {
  const { asset, row } = pending;
  if (row.emailSent || row.emailStatus === 'sent' || row.emailStatus === 'skipped') return { outcome: 'skipped' };
  if (row.observationDate === null || !isValidObservationDate(row.observationDate)) return { outcome: 'skipped' };
  const claimed = await history.claimEmailAttempt(row.id, leaseMinutes);
  if (claimed === null) return { outcome: 'skipped' };
  const observedAt = row.observedAt ?? `${row.observationDate}T00:00:00Z`;
  const event: AlertEvent = {
    asset,
    result: { riskScore: row.riskScore, explanation: row.explanation },
    sceneId: row.sceneId,
    observationDate: row.observationDate,
    observationAgeHours: observationAgeHours(observedAt, now),
    triggeredAt: row.triggeredAt,
  };
  try {
    const outcome = await sendEmailOnly(sender, event, config);
    const emailStatus: EmailDeliveryStatus = outcome.emailSent ? 'sent' : config.emailEnabled ? 'failed' : 'skipped';
    const sentAt = outcome.emailSent ? now.toISOString() : null;
    await history.updateDelivery(row.id, {
      emailSent: outcome.emailSent,
      emailError: outcome.emailError,
      emailMessageId: outcome.emailMessageId,
      emailStatus,
      attemptedAt: now.toISOString(),
      emailSentAt: sentAt,
      expectedAttempts: claimed.emailAttempts,
    });
    return { outcome: outcome.emailSent ? 'delivered' : 'failed' };
  } catch (error: unknown) {
    return { outcome: 'failed', error };
  }
}

/**
 * Retry email delivery for alerts of one field whose email is still pending or failed and whose
 * first detection is inside the retry window. Each attempt is leased atomically, so concurrent
 * workers do not send the same retry at the same time. This does not repeat a delivered webhook.
 */
export async function retryPendingAlerts(asset: AlertAsset, config: AlertConfig, sender: AlertSender, history: AlertHistoryRepository, options: RetryPendingAlertsOptions = {}): Promise<RetryPendingAlertsResult> {
  const now = options.now ?? new Date();
  const windowHours = options.emailRetryWindowHours ?? DEFAULT_ALERT_EMAIL_RETRY_WINDOW_HOURS;
  const leaseMinutes = options.leaseMinutes ?? DEFAULT_EMAIL_RETRY_LEASE_MINUTES;
  const since = new Date(now.getTime() - windowHours * 3_600_000);
  const rows = await history.listPendingEmail(asset.id, since);
  let attempted = 0;
  let delivered = 0;
  let failed = 0;
  for (const row of rows) {
    const result = await retryPendingRow({ asset, row }, config, sender, history, now, leaseMinutes);
    if (result.error !== undefined) options.onError?.(result.error, { asset, row });
    if (result.outcome === 'skipped') continue;
    attempted += 1;
    if (result.outcome === 'delivered') delivered += 1; else failed += 1;
  }
  return { attempted, delivered, failed };
}

/**
 * Cross-asset sweep of pending or failed alert emails still inside the retry window. This is
 * independent of each asset's refresh schedule and also recovers rows left leased by a crashed
 * worker once the lease expires. Each row is fenced by its claim attempt number. A row error is
 * reported through onError and does not stop the rest of the sweep.
 */
export async function retryPendingAlertEmails(config: AlertConfig, sender: AlertSender, history: AlertHistoryRepository, options: RetryPendingAlertsOptions = {}): Promise<RetryPendingAlertsResult> {
  const now = options.now ?? new Date();
  const windowHours = options.emailRetryWindowHours ?? DEFAULT_ALERT_EMAIL_RETRY_WINDOW_HOURS;
  const leaseMinutes = options.leaseMinutes ?? DEFAULT_EMAIL_RETRY_LEASE_MINUTES;
  const since = new Date(now.getTime() - windowHours * 3_600_000);
  const rows = await history.listPendingEmailAll(since);
  let attempted = 0;
  let delivered = 0;
  let failed = 0;
  for (const pending of rows) {
    try {
      const result = await retryPendingRow(pending, config, sender, history, now, leaseMinutes);
      if (result.error !== undefined) {
        failed += 1;
        attempted += 1;
        options.onError?.(result.error, pending);
        continue;
      }
      if (result.outcome === 'skipped') continue;
      attempted += 1;
      if (result.outcome === 'delivered') delivered += 1; else failed += 1;
    } catch (error: unknown) {
      attempted += 1;
      failed += 1;
      options.onError?.(error, pending);
    }
  }
  return { attempted, delivered, failed };
}
