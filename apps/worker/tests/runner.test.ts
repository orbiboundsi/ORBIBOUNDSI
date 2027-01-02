import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadWorkerConfig } from '../src/config.js';
import { createRunSummary } from '../src/runner.js';

test('loads bounded run-once worker configuration with approved threshold defaults', () => {
  const config = loadWorkerConfig({ WORKER_ID: 'worker-a', STAC_API_URL: 'https://stac.test/search', STAC_COLLECTION: 'demo', WORKER_MAX_ASSETS: '25', WORKER_STALE_AFTER_MINUTES: '45' });
  assert.deepEqual(config, {
    workerId: 'worker-a',
    stacApiUrl: 'https://stac.test/search',
    stacCollection: 'demo',
    maxAssets: 25,
    staleAfterMinutes: 45,
    maxObservationAgeHours: 144,
    baselineWindowDays: 90,
    shortRetryDelayHours: 24,
    alertEmailRetryWindowHours: 48,
    stacCandidateLimit: 20,
  });
});

test('reads configurable freshness and retry thresholds from the environment', () => {
  const config = loadWorkerConfig({
    MAX_OBSERVATION_AGE_HOURS: '72',
    BASELINE_WINDOW_DAYS: '60',
    SHORT_RETRY_DELAY_HOURS: '12',
    ALERT_EMAIL_RETRY_WINDOW_HOURS: '24',
    STAC_CANDIDATE_LIMIT: '10',
  });
  assert.equal(config.maxObservationAgeHours, 72);
  assert.equal(config.baselineWindowDays, 60);
  assert.equal(config.shortRetryDelayHours, 12);
  assert.equal(config.alertEmailRetryWindowHours, 24);
  assert.equal(config.stacCandidateLimit, 10);
});

test('rejects invalid worker limits and thresholds', () => {
  assert.throws(() => loadWorkerConfig({ WORKER_MAX_ASSETS: '0' }), /WORKER_CONFIG_INVALID/);
  assert.throws(() => loadWorkerConfig({ WORKER_STALE_AFTER_MINUTES: 'nope' }), /WORKER_CONFIG_INVALID/);
  assert.throws(() => loadWorkerConfig({ MAX_OBSERVATION_AGE_HOURS: '0' }), /MAX_OBSERVATION_AGE_HOURS/);
  assert.throws(() => loadWorkerConfig({ BASELINE_WINDOW_DAYS: '-5' }), /BASELINE_WINDOW_DAYS/);
  assert.throws(() => loadWorkerConfig({ SHORT_RETRY_DELAY_HOURS: 'abc' }), /SHORT_RETRY_DELAY_HOURS/);
  assert.throws(() => loadWorkerConfig({ ALERT_EMAIL_RETRY_WINDOW_HOURS: '1.5' }), /ALERT_EMAIL_RETRY_WINDOW_HOURS/);
  assert.throws(() => loadWorkerConfig({ STAC_CANDIDATE_LIMIT: '0' }), /STAC_CANDIDATE_LIMIT/);
});

test('summarizes completed, skipped, and failed assets', () => {
  const summary = createRunSummary('worker-a', new Date('2026-10-10T00:00:00Z'), new Date('2026-10-10T00:00:02Z'), 4, [
    { assetId: 'a', status: 'complete' },
    { assetId: 'b', status: 'warming_up', errorCode: 'BASELINE_WARMUP' },
    { assetId: 'c', status: 'failed', errorCode: 'STAC_API_TIMEOUT' },
    { assetId: 'd', status: 'ready', errorCode: 'STALE_OBSERVATION' },
  ], 'run-1');
  assert.deepEqual(summary, { runId: 'run-1', workerId: 'worker-a', startedAt: '2026-10-10T00:00:00.000Z', finishedAt: '2026-10-10T00:00:02.000Z', durationMs: 2000, claimedCount: 4, completedCount: 3, failedCount: 1, skippedCount: 2 });
});
