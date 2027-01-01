import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AlertError, retryPendingAlerts, retryPendingAlertEmails, sendAlert } from '../src/index.js';
import type { AlertDetectionInput, AlertDeliveryUpdate, AlertHistoryRepository, AlertHistoryRow, AlertSender, PendingAlertEmail } from '../src/index.js';
import type { AnomalyResult } from '@orbibound-ai/anomaly-engine';

const OBSERVATION_DATE = '2026-12-04';
const OBSERVED_AT = '2026-12-04T00:00:00Z';
const TRIGGERED_AT = new Date('2026-12-05T00:00:00Z');
const result: AnomalyResult = { riskScore: 86, explanation: 'High anomaly', baselineValue: 1, currentValue: 2, percentChange: 100, zScore: 3, observationDate: OBSERVATION_DATE };
const asset = { id: 'a1', assetName: 'Field', threshold: 75 };
const webhookConfig = { webhookEnabled: true, emailEnabled: false, emailRecipients: [], webhookUrl: 'https://hooks.example.test/alert' };
const emailConfig = { webhookEnabled: false, emailEnabled: true, emailRecipients: ['ops@example.test'] };

/** In-memory repository that mirrors the database unique claim and the leased email attempt update. */
class MemoryAlertHistory implements AlertHistoryRepository {
  public rows: AlertHistoryRow[] = [];
  public currentTime = new Date(TRIGGERED_AT);
  public async createPending(entry: AlertDetectionInput): Promise<AlertHistoryRow | null> {
    if (this.rows.some((row) => row.assetId === entry.assetId && row.observationDate === entry.observationDate)) return null;
    if (entry.dedupeKey.length === 0) return null;
    const row: AlertHistoryRow = {
      id: `alert-${this.rows.length + 1}`,
      ...entry,
      triggeredAt: entry.triggeredAt,
      webhookDelivered: false,
      webhookError: null,
      webhookDeliveredAt: null,
      emailSent: false,
      emailError: null,
      emailStatus: 'pending',
      emailAttempts: 0,
      lastEmailAttemptAt: null,
      emailSentAt: null,
      emailMessageId: null,
    };
    this.rows.push(row);
    return { ...row };
  }
  public async findByDate(assetId: string, observationDate: string): Promise<AlertHistoryRow | null> {
    const row = this.rows.find((item) => item.assetId === assetId && item.observationDate === observationDate);
    return row === undefined ? null : { ...row };
  }
  public async claimEmailAttempt(id: string, leaseMinutes: number): Promise<AlertHistoryRow | null> {
    const row = this.rows.find((item) => item.id === id);
    if (row === undefined || row.emailSent || (row.emailStatus !== 'pending' && row.emailStatus !== 'failed')) return null;
    if (row.lastEmailAttemptAt !== null && new Date(row.lastEmailAttemptAt).getTime() > this.currentTime.getTime() - leaseMinutes * 60_000) return null;
    row.emailStatus = 'pending';
    row.emailAttempts += 1;
    row.lastEmailAttemptAt = this.currentTime.toISOString();
    return { ...row };
  }
  public assets: Record<string, { id: string; assetName: string; threshold: number; refresh_frequency_days?: number }> = {
    a1: asset,
    a2: { id: 'a2', assetName: 'South field (5-day refresh)', threshold: 75, refresh_frequency_days: 5 },
  };
  public async updateDelivery(id: string, update: AlertDeliveryUpdate): Promise<void> {
    const row = this.rows.find((item) => item.id === id);
    if (row === undefined) throw new Error('ALERT_ROW_MISSING');
    if (row.emailAttempts !== update.expectedAttempts) throw Object.assign(new Error('ALERT_DELIVERY_FENCED'), { code: 'ALERT_DELIVERY_FENCED' });
    if (update.webhookDelivered !== undefined) row.webhookDelivered = update.webhookDelivered;
    if (update.webhookError !== undefined) row.webhookError = update.webhookError;
    if (update.webhookDeliveredAt !== undefined) row.webhookDeliveredAt = update.webhookDeliveredAt;
    row.emailSent = update.emailSent;
    row.emailError = update.emailError;
    row.emailMessageId = update.emailMessageId;
    row.emailStatus = update.emailStatus;
    row.emailSentAt = update.emailSentAt;
  }
  public async listPendingEmail(assetId: string, since: Date): Promise<AlertHistoryRow[]> {
    return this.rows.filter((row) => row.assetId === assetId && !row.emailSent && (row.emailStatus === 'pending' || row.emailStatus === 'failed') && new Date(row.triggeredAt).getTime() >= since.getTime()).map((row) => ({ ...row }));
  }
  public async listPendingEmailAll(since: Date): Promise<PendingAlertEmail[]> {
    return this.rows.filter((row) => !row.emailSent && (row.emailStatus === 'pending' || row.emailStatus === 'failed') && new Date(row.triggeredAt).getTime() >= since.getTime()).map((row) => ({
      asset: this.assets[row.assetId] ?? { id: row.assetId, assetName: row.assetId, threshold: row.threshold },
      row: { ...row },
    }));
  }
}

function recordingSender(behaviour: { email?: 'ok' | 'fail'; messageId?: string | null } = {}) {
  const calls = { send: 0, sendEmail: 0 };
  const sender: AlertSender = {
    send: async () => {
      calls.send += 1;
      const emailFails = behaviour.email === 'fail';
      return { webhookDelivered: true, emailSent: !emailFails && behaviour.email !== undefined, webhookError: null, emailError: emailFails ? 'SMTP timeout after DATA' : null, emailMessageId: behaviour.messageId ?? null };
    },
    sendEmail: async () => {
      calls.sendEmail += 1;
      const emailFails = behaviour.email === 'fail';
      return { emailSent: !emailFails, emailError: emailFails ? 'SMTP timeout after DATA' : null, emailMessageId: emailFails ? null : behaviour.messageId ?? null };
    },
  };
  return { sender, calls };
}

function options() {
  return { observationDate: OBSERVATION_DATE, observedAt: OBSERVED_AT };
}

test('sends and records a threshold breach', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok', messageId: '<msg-1@example.test>' });
  const output = await sendAlert(asset, result, 'scene-1', emailConfig, sender, history, TRIGGERED_AT, options());
  assert.equal(output.webhookDelivered, true);
  assert.equal(output.emailSent, true);
  assert.equal(output.duplicate, false);
  assert.equal(output.emailStatus, 'sent');
  assert.equal(output.emailMessageId, '<msg-1@example.test>');
  assert.equal(output.dedupeKey, 'a1:2026-12-04');
  assert.equal(calls.send, 1);
  assert.equal(history.rows.length, 1);
  assert.equal(history.rows[0]?.emailAttempts, 1);
  assert.equal(history.rows[0]?.observationDate, OBSERVATION_DATE);
  assert.equal(history.rows[0]?.observedAt, OBSERVED_AT);
});

test('skips below-threshold result', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  const output = await sendAlert(asset, { ...result, riskScore: 50 }, 'scene-1', webhookConfig, sender, history, TRIGGERED_AT, options());
  assert.equal(output.webhookDelivered, false);
  assert.equal(output.duplicate, false);
  assert.equal(calls.send, 0);
  assert.equal(history.rows.length, 0);
});

test('deduplicates an existing observation-date alert', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  await sendAlert(asset, result, 'scene-1', emailConfig, sender, history, TRIGGERED_AT, options());
  const output = await sendAlert(asset, result, 'scene-1', emailConfig, sender, history, TRIGGERED_AT, options());
  assert.equal(output.duplicate, true);
  assert.equal(output.emailSent, true);
  assert.equal(calls.send, 1);
});

test('case 13: two different scene IDs from the same field and capture date produce one alert', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  const first = await sendAlert(asset, result, 'S2A_15TVG_20261204_1_L2A', emailConfig, sender, history, TRIGGERED_AT, options());
  const second = await sendAlert(asset, result, 'S2B_15TVG_20261204_0_L2A', emailConfig, sender, history, TRIGGERED_AT, options());
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(calls.send, 1);
  assert.equal(history.rows.length, 1);
});

test('case 14: retry after a failed email delivery succeeds and is not treated as a duplicate', async () => {
  const history = new MemoryAlertHistory();
  const failing = recordingSender({ email: 'fail' });
  const first = await sendAlert(asset, result, 'scene-1', emailConfig, failing.sender, history, TRIGGERED_AT, options());
  assert.equal(first.emailSent, false);
  assert.equal(first.emailStatus, 'failed');
  assert.equal(history.rows[0]?.emailError, 'SMTP timeout after DATA');
  assert.equal(history.rows[0]?.emailAttempts, 1);

  const working = recordingSender({ email: 'ok', messageId: '<msg-2@example.test>' });
  const later = new Date(TRIGGERED_AT.getTime() + 24 * 3_600_000);
  history.currentTime = later;
  const retry = await retryPendingAlerts(asset, emailConfig, working.sender, history, { now: later, emailRetryWindowHours: 48 });
  assert.deepEqual(retry, { attempted: 1, delivered: 1, failed: 0 });
  assert.equal(history.rows.length, 1, 'the same alert row is updated');
  assert.equal(history.rows[0]?.emailSent, true);
  assert.equal(history.rows[0]?.emailStatus, 'sent');
  assert.equal(history.rows[0]?.emailAttempts, 2);
  assert.equal(history.rows[0]?.emailMessageId, '<msg-2@example.test>');
  assert.equal(working.calls.sendEmail, 1, 'retry sends email only');
  assert.equal(working.calls.send, 0, 'retry does not repeat the delivered webhook');
});

test('case 15: concurrent send for the same field and observation date produces one email', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  const [first, second] = await Promise.all([
    sendAlert(asset, result, 'scene-a', emailConfig, sender, history, TRIGGERED_AT, options()),
    sendAlert(asset, result, 'scene-b', emailConfig, sender, history, TRIGGERED_AT, options()),
  ]);
  assert.equal(calls.send, 1);
  assert.equal(history.rows.length, 1);
  assert.deepEqual([first.duplicate, second.duplicate].sort(), [false, true]);
});

test('case 16: changing the field threshold does not re-alert for the same observation date', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  await sendAlert(asset, result, 'scene-a', emailConfig, sender, history, TRIGGERED_AT, options());
  const reAlert = await sendAlert({ ...asset, threshold: 60 }, result, 'scene-a', emailConfig, sender, history, TRIGGERED_AT, options());
  assert.equal(reAlert.duplicate, true);
  assert.equal(calls.send, 1);
});

test('regression: a new UTC observation date can alert again for the same field', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  await sendAlert(asset, result, 'scene-a', emailConfig, sender, history, TRIGGERED_AT, options());
  const nextDay = await sendAlert(asset, { ...result, observationDate: '2026-12-05' }, 'scene-b', emailConfig, sender, history, new Date('2026-12-06T00:00:00Z'), { observationDate: '2026-12-05', observedAt: '2026-12-05T00:00:00Z' });
  assert.equal(nextDay.duplicate, false);
  assert.equal(calls.send, 2);
  assert.equal(history.rows.length, 2);
});

test('regression: retry window stops retries and delivered alerts are never retried', async () => {
  const history = new MemoryAlertHistory();
  const failing = recordingSender({ email: 'fail' });
  await sendAlert(asset, result, 'scene-1', emailConfig, failing.sender, history, TRIGGERED_AT, options());
  const later = new Date(TRIGGERED_AT.getTime() + 49 * 3_600_000);
  history.currentTime = later;
  const outsideWindow = await retryPendingAlerts(asset, emailConfig, recordingSender({ email: 'ok' }).sender, history, { now: later, emailRetryWindowHours: 48 });
  assert.deepEqual(outsideWindow, { attempted: 0, delivered: 0, failed: 0 });

  const inside = new Date(TRIGGERED_AT.getTime() + 12 * 3_600_000);
  history.currentTime = inside;
  const delivered = await retryPendingAlerts(asset, emailConfig, recordingSender({ email: 'ok', messageId: '<ok@example.test>' }).sender, history, { now: inside, emailRetryWindowHours: 48 });
  assert.deepEqual(delivered, { attempted: 1, delivered: 1, failed: 0 });
  history.currentTime = new Date(inside.getTime() + 60 * 60_000);
  const again = await retryPendingAlerts(asset, emailConfig, recordingSender({ email: 'ok' }).sender, history, { now: history.currentTime, emailRetryWindowHours: 48 });
  assert.deepEqual(again, { attempted: 0, delivered: 0, failed: 0 });
});

test('regression: a leased pending attempt blocks a concurrent retry worker', async () => {
  const history = new MemoryAlertHistory();
  const failing = recordingSender({ email: 'fail' });
  await sendAlert(asset, result, 'scene-1', emailConfig, failing.sender, history, TRIGGERED_AT, options());
  const soon = new Date(TRIGGERED_AT.getTime() + 60_000);
  history.currentTime = soon;
  const blocked = await retryPendingAlerts(asset, emailConfig, recordingSender({ email: 'ok' }).sender, history, { now: soon, emailRetryWindowHours: 48, leaseMinutes: 5 });
  assert.deepEqual(blocked, { attempted: 0, delivered: 0, failed: 0 });
});

test('F-02: cross-asset sweep retries a failed email for a 5-day refresh asset inside the 48-hour window', async () => {
  const history = new MemoryAlertHistory();
  const fiveDayAsset = { id: 'a2', assetName: 'South field (5-day refresh)', threshold: 75 };
  const first = await sendAlert(fiveDayAsset, result, 'scene-a2', emailConfig, recordingSender({ email: 'fail' }).sender, history, TRIGGERED_AT, options());
  assert.equal(first.emailStatus, 'failed');

  // One day later: the asset itself is not processed (5-day refresh). The run-start sweep retries it.
  const dayLater = new Date(TRIGGERED_AT.getTime() + 24 * 3_600_000);
  history.currentTime = dayLater;
  const working = recordingSender({ email: 'ok', messageId: '<sweep@example.test>' });
  const retry = await retryPendingAlertEmails(emailConfig, working.sender, history, { now: dayLater, emailRetryWindowHours: 48, leaseMinutes: 5 });
  assert.deepEqual(retry, { attempted: 1, delivered: 1, failed: 0 });
  assert.equal(history.rows[0]?.emailStatus, 'sent');
  assert.equal(history.rows[0]?.emailMessageId, '<sweep@example.test>');
  assert.equal(working.calls.sendEmail, 1);

  // After the 48-hour window the sweep stops retrying.
  const history2 = new MemoryAlertHistory();
  await sendAlert(fiveDayAsset, result, 'scene-a2', emailConfig, recordingSender({ email: 'fail' }).sender, history2, TRIGGERED_AT, options());
  const tooLate = new Date(TRIGGERED_AT.getTime() + 49 * 3_600_000);
  history2.currentTime = tooLate;
  const stopped = await retryPendingAlertEmails(emailConfig, recordingSender({ email: 'ok' }).sender, history2, { now: tooLate, emailRetryWindowHours: 48, leaseMinutes: 5 });
  assert.deepEqual(stopped, { attempted: 0, delivered: 0, failed: 0 });
});

test('F-02: sweep recovers a row left leased by a crashed worker after the lease expires', async () => {
  const history = new MemoryAlertHistory();
  await sendAlert(asset, result, 'scene-1', emailConfig, recordingSender({ email: 'fail' }).sender, history, TRIGGERED_AT, options());
  // Mirror a worker that crashed after claiming the attempt and before saving the result.
  const row = history.rows[0];
  assert.ok(row !== undefined);
  row.emailStatus = 'pending';
  row.emailSent = false;
  row.lastEmailAttemptAt = TRIGGERED_AT.toISOString();

  const leased = new Date(TRIGGERED_AT.getTime() + 4 * 60_000);
  history.currentTime = leased;
  const blocked = await retryPendingAlertEmails(emailConfig, recordingSender({ email: 'ok' }).sender, history, { now: leased, emailRetryWindowHours: 48, leaseMinutes: 5 });
  assert.deepEqual(blocked, { attempted: 0, delivered: 0, failed: 0 });

  const expired = new Date(TRIGGERED_AT.getTime() + 6 * 60_000);
  history.currentTime = expired;
  const recovered = await retryPendingAlertEmails(emailConfig, recordingSender({ email: 'ok', messageId: '<recovered@example.test>' }).sender, history, { now: expired, emailRetryWindowHours: 48, leaseMinutes: 5 });
  assert.deepEqual(recovered, { attempted: 1, delivered: 1, failed: 0 });
  assert.equal(history.rows[0]?.emailSent, true);
  assert.equal(history.rows[0]?.emailAttempts, 2);
});

test('F-06: a stale attempt cannot overwrite a newer delivery result', async () => {
  const history = new MemoryAlertHistory();
  await sendAlert(asset, result, 'scene-1', emailConfig, recordingSender({ email: 'fail' }).sender, history, TRIGGERED_AT, options());
  const row = history.rows[0];
  assert.ok(row !== undefined);
  const later = new Date(TRIGGERED_AT.getTime() + 6 * 60_000);
  history.currentTime = later;
  const claimedByNewWorker = await history.claimEmailAttempt(row.id, 5);
  assert.equal(claimedByNewWorker?.emailAttempts, 2);
  const staleUpdate: AlertDeliveryUpdate = { emailSent: false, emailError: 'late failure', emailMessageId: null, emailStatus: 'failed', attemptedAt: later.toISOString(), emailSentAt: null, expectedAttempts: 1 };
  await assert.rejects(() => history.updateDelivery(row.id, staleUpdate), { code: 'ALERT_DELIVERY_FENCED' });
  assert.equal(history.rows[0]?.emailAttempts, 2, 'the newer claim is not overwritten');
});

test('regression: a sweep row error is counted as attempted and failed', async () => {
  const history = new MemoryAlertHistory();
  await sendAlert(asset, result, 'scene-1', emailConfig, recordingSender({ email: 'fail' }).sender, history, TRIGGERED_AT, options());
  const later = new Date(TRIGGERED_AT.getTime() + 6 * 60_000);
  history.currentTime = later;
  history.claimEmailAttempt = async () => { throw new Error('database unavailable'); };
  const errors: unknown[] = [];
  const outcome = await retryPendingAlertEmails(emailConfig, recordingSender({ email: 'ok' }).sender, history, { now: later, emailRetryWindowHours: 48, leaseMinutes: 5, onError: (error) => { errors.push(error); } });
  assert.deepEqual(outcome, { attempted: 1, delivered: 0, failed: 1 });
  assert.equal(errors.length, 1);
});

test('F-07: a sender configuration error propagates and leaves the row pending', async () => {
  const history = new MemoryAlertHistory();
  const misconfigured: AlertSender = { send: async () => { throw new AlertError('ALERT_CONFIG_INVALID', 'Email alerts are enabled but SMTP is not configured'); } };
  await assert.rejects(() => sendAlert(asset, result, 'scene-1', emailConfig, misconfigured, history, TRIGGERED_AT, options()), (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID');
  assert.equal(history.rows.length, 1);
  assert.equal(history.rows[0]?.emailSent, false);
  assert.equal(history.rows[0]?.emailStatus, 'pending');
});

test('F-10: an invalid observation date is rejected before an alert row is created', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender({ email: 'ok' });
  await assert.rejects(
    () => sendAlert(asset, { ...result, observationDate: 'not-a-date' }, 'scene-1', emailConfig, sender, history, TRIGGERED_AT, { observationDate: '2026-13-99', observedAt: OBSERVED_AT }),
    (error: unknown) => error instanceof AlertError && error.code === 'ALERT_INVALID_OBSERVATION_DATE',
  );
  assert.equal(history.rows.length, 0);
  assert.equal(calls.send, 0);
});

test('regression: email disabled records a skipped email and no retry is attempted', async () => {
  const history = new MemoryAlertHistory();
  const { sender, calls } = recordingSender();
  const output = await sendAlert(asset, result, 'scene-1', { webhookEnabled: true, emailEnabled: false, emailRecipients: [], webhookUrl: 'https://hooks.example.test/alert' }, sender, history, TRIGGERED_AT, options());
  assert.equal(output.emailStatus, 'skipped');
  assert.equal(output.webhookDelivered, true);
  assert.equal(calls.send, 1);
  const retry = await retryPendingAlerts(asset, webhookConfig, sender, history, { now: new Date(TRIGGERED_AT.getTime() + 3_600_000), emailRetryWindowHours: 48 });
  assert.deepEqual(retry, { attempted: 0, delivered: 0, failed: 0 });
});
