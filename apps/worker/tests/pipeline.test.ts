import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AlertError, sendAlert, WebhookSender, type AlertConfig, type AlertDeliveryUpdate, type AlertDetectionInput, type AlertHistoryRepository, type AlertHistoryRow, type AlertSender, type EmailDeliveryOutcome, type PendingAlertEmail } from '@orbibound-ai/alert-service';
import { CompositeAlertSender, runPendingAlertSweep, sweepAlertEmails } from '../src/pipeline.js';
import { DEFAULT_WORKER_THRESHOLDS, type WorkerDependencies } from '../src/types.js';

const NOW = new Date('2026-12-05T00:00:00Z');
const emailConfig: AlertConfig = { webhookEnabled: false, emailEnabled: true, emailRecipients: ['ops@example.test'] };

class SweepHistory implements AlertHistoryRepository {
  public rows: AlertHistoryRow[] = [];
  public assets = new Map<string, { id: string; assetName: string; threshold: number; refresh_frequency_days: number }>();
  public updates: AlertDeliveryUpdate[] = [];
  public currentTime = NOW;
  public async createPending(entry: AlertDetectionInput): Promise<AlertHistoryRow | null> {
    if (this.rows.some((row) => row.assetId === entry.assetId && row.observationDate === entry.observationDate)) return null;
    const row: AlertHistoryRow = {
      id: `alert-${this.rows.length + 1}`, ...entry, triggeredAt: entry.triggeredAt,
      webhookDelivered: false, webhookError: null, webhookDeliveredAt: null,
      emailSent: false, emailError: null, emailStatus: 'pending', emailAttempts: 0,
      lastEmailAttemptAt: null, emailSentAt: null, emailMessageId: null,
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
    this.updates.push(update);
  }
  public async listPendingEmail(assetId: string, since: Date): Promise<AlertHistoryRow[]> {
    return this.rows.filter((row) => row.assetId === assetId && !row.emailSent && (row.emailStatus === 'pending' || row.emailStatus === 'failed') && new Date(row.triggeredAt).getTime() >= since.getTime()).map((row) => ({ ...row }));
  }
  public async listPendingEmailAll(since: Date): Promise<PendingAlertEmail[]> {
    return this.rows.filter((row) => !row.emailSent && (row.emailStatus === 'pending' || row.emailStatus === 'failed') && new Date(row.triggeredAt).getTime() >= since.getTime()).flatMap((row) => {
      const asset = this.assets.get(row.assetId);
      return asset === undefined ? [] : [{ asset, row: { ...row } }];
    });
  }
}

function failedRow(assetId: string): AlertHistoryRow {
  return {
    id: 'alert-1', assetId, sceneId: 'scene-1', observationDate: '2026-12-04', observedAt: '2026-12-04T00:00:00Z',
    riskScore: 86, threshold: 75, explanation: 'High anomaly', dedupeKey: `${assetId}:2026-12-04`, triggeredAt: '2026-12-05T00:00:00Z',
    webhookDelivered: true, webhookError: null, webhookDeliveredAt: '2026-12-05T00:00:00Z', emailSent: false, emailError: 'SMTP timeout', emailStatus: 'failed',
    emailAttempts: 1, lastEmailAttemptAt: '2026-12-05T00:00:00Z', emailSentAt: null, emailMessageId: null,
  };
}

test('F-02: the run-start sweep retries a failed email for a 5-day refresh asset without asset processing', async () => {
  const history = new SweepHistory();
  history.assets.set('asset-5day', { id: 'asset-5day', assetName: 'Five day field', threshold: 75, refresh_frequency_days: 5 });
  history.rows.push(failedRow('asset-5day'));
  let sends = 0;
  const sender: AlertSender = {
    send: async () => { throw new Error('sweep must not repeat a delivered webhook'); },
    sendEmail: async (event): Promise<EmailDeliveryOutcome> => { sends += 1; assert.equal(event.asset.id, 'asset-5day'); return { emailSent: true, emailError: null, emailMessageId: '<sweep@example.test>' }; },
  };
  // 24 hours after the failed attempt, with no asset run for the 5-day schedule, the sweep delivers it.
  const sweepTime = new Date('2026-12-06T00:00:00Z');
  history.currentTime = sweepTime;
  const outcome = await sweepAlertEmails(history, sender, emailConfig, DEFAULT_WORKER_THRESHOLDS, sweepTime);
  assert.deepEqual(outcome, { attempted: 1, delivered: 1, failed: 0 });
  assert.equal(sends, 1);
  assert.equal(history.rows[0]?.emailSent, true);
  assert.equal(history.rows[0]?.emailStatus, 'sent');
  assert.equal(history.rows[0]?.emailAttempts, 2);
  assert.equal(history.updates[0]?.expectedAttempts, 2);
});

test('F-07: the sweep reports a row error through structured logging and keeps going', async () => {
  const history = new SweepHistory();
  history.assets.set('asset-5day', { id: 'asset-5day', assetName: 'Five day field', threshold: 75, refresh_frequency_days: 5 });
  history.rows.push(failedRow('asset-5day'));
  const sender: AlertSender = {
    send: async () => { throw new Error('unused'); },
    sendEmail: async () => { throw new AlertError('ALERT_CONFIG_INVALID', 'Email alerts are enabled but SMTP is not configured'); },
  };
  const original = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  const sweepTime = new Date('2026-12-06T00:00:00Z');
  history.currentTime = sweepTime;
  try {
    const outcome = await sweepAlertEmails(history, sender, emailConfig, DEFAULT_WORKER_THRESHOLDS, sweepTime);
    assert.deepEqual(outcome, { attempted: 1, delivered: 0, failed: 1 });
  } finally {
    console.error = original;
  }
  assert.ok(lines.some((line) => line.includes('"event":"alert_email_retry_failed"') && line.includes('ALERT_CONFIG_INVALID')));
  assert.equal(history.rows[0]?.emailSent, false, 'the row stays pending for a later retry');
});

test('F-02/F-07: a run-start sweep failure is logged and does not stop the run', async () => {
  const original = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    const deps = { sweepPendingAlertEmails: async () => { throw Object.assign(new Error('database unavailable'), { code: 'ALERT_DB_UNAVAILABLE' }); } } as unknown as WorkerDependencies;
    const result = await runPendingAlertSweep(deps, 'worker-test');
    assert.equal(result, null);
    assert.ok(lines.some((line) => line.includes('"event":"alert_email_sweep_failed"') && line.includes('ALERT_DB_UNAVAILABLE')));
  } finally {
    console.error = original;
  }
});

test('regression: missing SMTP settings still delivers the webhook before the configuration error and saves the webhook state', async () => {
  const history = new SweepHistory();
  let webhookCalls = 0;
  const webhook = {
    send: async () => { webhookCalls += 1; return { webhookDelivered: true, emailSent: false, webhookError: null, emailError: null, emailMessageId: null }; },
  } as unknown as WebhookSender;
  const sender = new CompositeAlertSender(webhook);
  const config: AlertConfig = { webhookEnabled: true, emailEnabled: true, emailRecipients: ['ops@example.test'], webhookUrl: 'https://hooks.example.test/alert' };
  const triggerTime = new Date('2026-12-05T00:00:00Z');
  await assert.rejects(
    () => sendAlert({ id: 'asset-1', assetName: 'Field', threshold: 75 }, { riskScore: 86, explanation: 'High anomaly' } as unknown as Parameters<typeof sendAlert>[1], 'scene-1', config, sender, history, triggerTime, { observationDate: '2026-12-04', observedAt: '2026-12-04T00:00:00Z' }),
    (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID',
  );
  assert.equal(webhookCalls, 1, 'the webhook is delivered even when SMTP settings are missing');
  assert.equal(history.rows.length, 1, 'the alert row is kept for a later email retry');
  const row = history.rows[0];
  assert.ok(row !== undefined);
  assert.equal(row.webhookDelivered, true, 'the delivered webhook is saved on the alert row');
  assert.equal(row.webhookError, null);
  assert.equal(row.webhookDeliveredAt, triggerTime.toISOString(), 'the webhook delivery timestamp is saved');
  assert.equal(row.emailSent, false);
  assert.equal(row.emailStatus, 'pending', 'email stays pending for a later retry');
  assert.equal(history.updates.length, 1);
  assert.equal(history.updates[0]?.attemptedAt, triggerTime.toISOString());
});

test('F-07: email enabled without SMTP configuration is a configuration error, not a silent failed attempt', async () => {
  const sender = new CompositeAlertSender(new WebhookSender());
  const event = {
    asset: { id: 'asset-1', assetName: 'Field', threshold: 75 },
    result: { riskScore: 86, explanation: 'High anomaly' },
    sceneId: 'scene-1', observationDate: '2026-12-04', observationAgeHours: 2, triggeredAt: '2026-12-05T00:00:00Z',
  };
  await assert.rejects(() => sender.send(event, emailConfig), (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID');
  await assert.rejects(() => sender.sendEmail(event, emailConfig), (error: unknown) => error instanceof AlertError && error.code === 'ALERT_CONFIG_INVALID');
  // Email disabled with no SMTP stays a normal skipped channel.
  const disabled = await sender.send(event, { webhookEnabled: false, emailEnabled: false, emailRecipients: [] });
  assert.equal(disabled.emailSent, false);
  assert.equal(disabled.emailError, null);
});
