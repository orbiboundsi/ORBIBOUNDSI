import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processAsset, orderCandidates, assetFreshness } from '../src/processor.js';
import { DEFAULT_WORKER_THRESHOLDS, type AssetUpdatePatch, type ClaimedAsset, type ProcessingLogEntry, type SelectedScene, type WorkerDependencies } from '../src/types.js';
import type { SceneData } from '@orbibound-ai/anomaly-engine';

const NOW = new Date('2026-12-04T02:00:00Z');
const asset: ClaimedAsset = { id: 'asset-1', user_id: 'user-1', asset_name: 'Test', geo_boundary: {}, refresh_frequency_days: 5, alert_threshold: 50 };

type FixtureScene = SceneData & { observedAt: string };

function legacyHistory(): FixtureScene[] {
  return [
    { sceneId: 'h1', datetime: '2026-10-01T00:00:00Z', observedAt: '2026-10-01T00:00:00Z', cloudCover: 1, meanReflectance: 1 },
    { sceneId: 'h2', datetime: '2026-10-02T00:00:00Z', observedAt: '2026-10-02T00:00:00Z', cloudCover: 1, meanReflectance: 1 },
    { sceneId: 'h3', datetime: '2026-10-03T00:00:00Z', observedAt: '2026-10-03T00:00:00Z', cloudCover: 1, meanReflectance: 1 },
  ];
}

function agriHistory(): FixtureScene[] {
  return [1, 2, 3].map((day) => ({ sceneId: `h${day}`, datetime: `2026-12-0${day}T00:00:00Z`, observedAt: `2026-12-0${day}T00:00:00Z`, cloudCover: 1, meanReflectance: 1, ndvi: 0.7, ndre: 0.45, isUsable: true }));
}

function candidate(sceneId: string, datetime: string, cloudCover: number): SelectedScene {
  return { sceneId, datetime, cloudCover, redHref: `https://example.test/${sceneId}/red.tif`, nirHref: `https://example.test/${sceneId}/nir.tif`, redEdgeHref: `https://example.test/${sceneId}/rededge.tif` };
}

function agriScene(sceneId: string, datetime: string, cloudCover = 5): FixtureScene {
  return { sceneId, datetime, observedAt: datetime, cloudCover, meanReflectance: 1, ndvi: 0.5, ndre: 0.35, isUsable: cloudCover <= 20 };
}

function legacyScene(sceneId: string, datetime: string, cloudCover = 1): FixtureScene {
  return { sceneId, datetime, observedAt: datetime, cloudCover, meanReflectance: 2 };
}

interface Harness {
  deps: WorkerDependencies;
  observations: FixtureScene[];
  patches: AssetUpdatePatch[];
  logs: ProcessingLogEntry[];
  schedules: Array<{ success: boolean; nextDelayHours: number | undefined }>;
  cogReads: string[];
  alerts: Array<{ sceneId: string; observationDate: string; observationAgeHours: number | null }>;
  retries: number;
}

function deps(input: {
  candidates: SelectedScene[] | (() => Promise<SelectedScene[]>);
  outputs: Record<string, FixtureScene>;
  history?: FixtureScene[];
  now?: Date;
  retryResult?: { attempted: number; delivered: number; failed: number };
  overrides?: Partial<WorkerDependencies>;
}): Harness {
  const harness: Harness = {
    observations: [...(input.history ?? [])],
    patches: [],
    logs: [],
    schedules: [],
    cogReads: [],
    alerts: [],
    retries: 0,
    deps: undefined as unknown as WorkerDependencies,
  };
  const now = input.now ?? NOW;
  harness.deps = {
    now: () => new Date(now),
    workerId: 'worker-test',
    stacApiUrl: 'https://example.test/search',
    thresholds: DEFAULT_WORKER_THRESHOLDS,
    fetchMetadata: async () => (typeof input.candidates === 'function' ? input.candidates() : input.candidates),
    readCog: async (_asset, scene) => {
      harness.cogReads.push(scene.sceneId);
      const output = input.outputs[scene.sceneId];
      if (output === undefined) throw new Error(`UNEXPECTED_COG_READ:${scene.sceneId}`);
      return { bytesRead: 20, scene: output };
    },
    loadHistory: async () => harness.observations.filter((scene) => scene.isUsable !== false),
    recordObservation: async (_assetId, scene) => {
      if (harness.observations.some((item) => item.sceneId === scene.sceneId)) return false;
      harness.observations.push({ ...scene, observedAt: scene.observedAt ?? scene.datetime });
      return true;
    },
    updateAsset: async (_assetId, patch) => { harness.patches.push(patch); },
    writeLog: async (entry) => { harness.logs.push(entry); },
    updateSchedule: async (_assetId, success, _refreshDays, _workerId, _now, nextDelayHours) => { harness.schedules.push({ success, nextDelayHours }); },
    sendAlert: async (_asset, _result, sceneId, observationDate, observationAgeHours) => { harness.alerts.push({ sceneId, observationDate, observationAgeHours }); },
    retryPendingAlerts: async () => { harness.retries += 1; return input.retryResult ?? { attempted: 0, delivered: 0, failed: 0 }; },
    ...input.overrides,
  };
  return harness;
}

function lastPatch(harness: Harness): AssetUpdatePatch {
  const patch = harness.patches.at(-1);
  assert.ok(patch !== undefined, 'expected an asset update');
  return patch;
}

// --- Existing behavior regression tests ---

test('regression: processes an asset after three historical observations and records success', async () => {
  const harness = deps({ candidates: [candidate('scene-1', '2026-10-09T00:00:00Z', 1)], outputs: { 'scene-1': legacyScene('scene-1', '2026-10-09T00:00:00Z') }, history: legacyHistory(), now: new Date('2026-10-09T01:00:00Z') });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'complete');
  assert.equal(result.result?.riskScore, 95);
  assert.equal(harness.schedules[0]?.nextDelayHours, undefined, 'full refresh only after a usable observation');
});

test('regression: keeps a fresh asset in warm-up and does not score it', async () => {
  const harness = deps({ candidates: [candidate('scene-1', '2026-10-09T00:00:00Z', 1)], outputs: { 'scene-1': legacyScene('scene-1', '2026-10-09T00:00:00Z') }, history: legacyHistory().slice(0, 2), now: new Date('2026-10-09T01:00:00Z') });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'warming_up');
  assert.equal(result.errorCode, 'BASELINE_WARMUP');
  assert.equal(result.result, undefined);
});

test('regression: does not count a duplicate scene twice', async () => {
  const currentScene = legacyScene('scene-1', '2026-10-09T00:00:00Z');
  const harness = deps({ candidates: [candidate('scene-1', '2026-10-09T00:00:00Z', 1)], outputs: { 'scene-1': currentScene }, history: [...legacyHistory(), currentScene], now: new Date('2026-10-09T01:00:00Z') });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'ready');
  assert.equal(result.errorCode, 'OBSERVATION_DUPLICATE');
  assert.equal(harness.schedules[0]?.nextDelayHours, 24);
});

test('regression: isolates processing failure and schedules a short retry', async () => {
  const harness = deps({ candidates: async () => { throw Object.assign(new Error('timeout'), { code: 'STAC_API_TIMEOUT' }); }, outputs: {} });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'STAC_API_TIMEOUT');
  assert.equal(harness.schedules.at(-1)?.success, false);
  assert.equal(harness.schedules.at(-1)?.nextDelayHours, 24);
});

test('regression: a fresh decline still alerts and updates the risk score', async () => {
  const currentScene = agriScene('S2A_fresh', '2026-12-04T00:00:00Z');
  const harness = deps({ candidates: [candidate('S2A_fresh', '2026-12-04T00:00:00Z', 5)], outputs: { S2A_fresh: currentScene }, history: agriHistory() });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'ready');
  assert.equal(result.result?.alertConfirmed, true);
  assert.equal(harness.alerts.length, 1);
  assert.equal(harness.alerts[0]?.sceneId, 'S2A_fresh');
  assert.equal(harness.alerts[0]?.observationDate, '2026-12-04');
  assert.equal(harness.alerts[0]?.observationAgeHours, 2);
  assert.equal(lastPatch(harness).riskScore, result.result?.riskScore);
  assert.equal(lastPatch(harness).dataFreshness, 'current');
  assert.equal(harness.schedules[0]?.nextDelayHours, undefined);
});

// --- Selection, cloudy handling and retry tests (audit cases 7-12) ---

test('case 7: a previously recorded cloudy scene is not re-selected and the next candidate is tried in the same run', async () => {
  const cloudy = candidate('S2B_cloudy', '2026-12-04T00:00:00Z', 55);
  const usable = candidate('S2A_clear', '2026-12-03T00:00:00Z', 5);
  const harness = deps({
    candidates: [cloudy, usable],
    outputs: { S2B_cloudy: legacyScene('S2B_cloudy', '2026-12-04T00:00:00Z', 55), S2A_clear: agriScene('S2A_clear', '2026-12-03T00:00:00Z') },
    history: [...agriHistory(), { sceneId: 'S2B_old_cloudy', datetime: '2026-12-02T00:00:00Z', observedAt: '2026-12-02T00:00:00Z', cloudCover: 60, meanReflectance: 0, ndvi: null, ndre: null, isUsable: false }],
  });
  const result = await processAsset(asset, harness.deps);
  assert.deepEqual(harness.cogReads, ['S2A_clear'], 'the cloudy scene is recorded without a band read');
  const cloudyRecord = harness.observations.find((scene) => scene.sceneId === 'S2B_cloudy');
  assert.equal(cloudyRecord?.isUsable, false);
  const usableRecord = harness.observations.find((scene) => scene.sceneId === 'S2A_clear');
  assert.equal(usableRecord?.isUsable, true);
  assert.equal(result.status, 'ready');
  assert.equal(lastPatch(harness).sceneId, 'S2A_clear');
  assert.equal(harness.observations.filter((scene) => scene.sceneId === 'S2B_old_cloudy').length, 1, 'old cloudy scene is untouched');
});

test('case 8: the newest usable scene is chosen over an older scene with lower cloud cover', async () => {
  const olderClear = candidate('S2A_old_clear', '2026-12-01T00:00:00Z', 1);
  const newerUsable = candidate('S2B_new_usable', '2026-12-03T00:00:00Z', 15);
  const harness = deps({
    candidates: [olderClear, newerUsable],
    outputs: { S2A_old_clear: agriScene('S2A_old_clear', '2026-12-01T00:00:00Z', 1), S2B_new_usable: agriScene('S2B_new_usable', '2026-12-03T00:00:00Z', 15) },
    history: agriHistory(),
  });
  const result = await processAsset(asset, harness.deps);
  assert.deepEqual(harness.cogReads, ['S2B_new_usable']);
  assert.equal(result.status, 'ready');
  assert.equal(lastPatch(harness).sceneId, 'S2B_new_usable');
  assert.equal(lastPatch(harness).riskScore, result.result?.riskScore);
});

test('case 8b: candidate order is deterministic for equal capture timestamps', () => {
  const ordered = orderCandidates([
    candidate('S2B_tile', '2026-12-03T00:00:00Z', 5),
    candidate('S2A_tile', '2026-12-03T00:00:00Z', 5),
    candidate('S2C_tile', '2026-12-02T00:00:00Z', 1),
  ]);
  assert.deepEqual(ordered.map((scene) => scene.sceneId), ['S2A_tile', 'S2B_tile', 'S2C_tile']);
});

test('case 9: no new usable scene schedules the short retry, not the full refresh interval', async () => {
  const harness = deps({
    candidates: [candidate('S2B_cloudy', '2026-12-04T00:00:00Z', 70)],
    outputs: {},
    history: agriHistory(),
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'ready');
  assert.equal(result.errorCode, 'NO_NEW_USABLE_SCENE');
  assert.equal(harness.schedules[0]?.nextDelayHours, 24);
  assert.equal(harness.schedules[0]?.nextDelayHours === undefined ? -1 : harness.schedules[0].nextDelayHours, DEFAULT_WORKER_THRESHOLDS.shortRetryDelayHours);
  assert.equal(harness.cogReads.length, 0);
  assert.equal(harness.observations.filter((scene) => scene.sceneId === 'S2B_cloudy' && scene.isUsable === false).length, 1);
});

test('case 9b: no unrecorded scenes is a normal skip with short retry and freshness update', async () => {
  // STAC only returned already-recorded scenes, so fetchMetadata returns an empty candidate list.
  const harness = deps({ candidates: [], outputs: {}, history: agriHistory() });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'ready');
  assert.equal(result.errorCode, 'NO_NEW_USABLE_SCENE');
  assert.equal(harness.schedules[0]?.success, true);
  assert.equal(harness.schedules[0]?.nextDelayHours, 24);
  const skipped = harness.logs.find((entry) => entry.errorCode === 'NO_NEW_USABLE_SCENE');
  assert.ok(skipped !== undefined);
  assert.equal(skipped.status, 'skipped');
  assert.equal(lastPatch(harness).dataFreshness, 'current');
  assert.equal(lastPatch(harness).lastUsableObservedAt, '2026-12-03T00:00:00Z');
});

test('F-04: the failure path recomputes freshness from the last usable observation', async () => {
  const harness = deps({
    candidates: async () => { throw Object.assign(new Error('timeout'), { code: 'STAC_API_TIMEOUT' }); },
    outputs: {},
    history: agriHistory(),
    now: new Date('2026-12-12T00:00:00Z'),
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'failed');
  assert.equal(lastPatch(harness).status, 'failed');
  assert.equal(lastPatch(harness).dataFreshness, 'stale', 'a failing asset does not keep a current badge past max age');
  assert.equal(lastPatch(harness).lastUsableObservedAt, '2026-12-03T00:00:00Z');
});

test('regression: a future capture is logged as invalid future data, not as a stale age', async () => {
  const future = '2026-12-04T03:00:00Z';
  const harness = deps({
    candidates: [candidate('S2A_future', future, 5)],
    outputs: { S2A_future: agriScene('S2A_future', future) },
    history: agriHistory(),
    now: new Date('2026-12-04T02:00:00Z'),
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.errorCode, 'STALE_OBSERVATION');
  const skipped = harness.logs.find((entry) => entry.errorCode === 'STALE_OBSERVATION');
  assert.ok(skipped !== undefined);
  assert.match(skipped.errorMessage ?? '', /Invalid future observation/);
  assert.doesNotMatch(skipped.errorMessage ?? '', /Stale observation/);
  assert.doesNotMatch(skipped.errorMessage ?? '', /Invalid observation timestamp/);
  assert.equal(harness.alerts.length, 0);
});

test('regression: an unparseable capture timestamp logs an invalid timestamp message, not a future observation', async () => {
  const invalid = 'not-a-timestamp';
  const harness = deps({
    candidates: [candidate('S2A_invalid', invalid, 5)],
    outputs: { S2A_invalid: agriScene('S2A_invalid', invalid) },
    history: agriHistory(),
    now: new Date('2026-12-04T02:00:00Z'),
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.errorCode, 'STALE_OBSERVATION');
  const skipped = harness.logs.find((entry) => entry.errorCode === 'STALE_OBSERVATION');
  assert.ok(skipped !== undefined);
  assert.match(skipped.errorMessage ?? '', /Invalid observation timestamp on S2A_invalid/);
  assert.doesNotMatch(skipped.errorMessage ?? '', /Invalid future observation/);
  assert.doesNotMatch(skipped.errorMessage ?? '', /future observation/);
  assert.doesNotMatch(skipped.errorMessage ?? '', /Stale observation/);
  assert.equal(harness.alerts.length, 0);
});

test('F-07: an alert delivery error is logged with a stable code and a processing log entry', async () => {
  const harness = deps({
    candidates: [candidate('S2A_fresh', '2026-12-04T00:00:00Z', 5)],
    outputs: { S2A_fresh: agriScene('S2A_fresh', '2026-12-04T00:00:00Z') },
    history: agriHistory(),
    overrides: {
      sendAlert: async () => { throw Object.assign(new Error('Email alerts are enabled but SMTP is not configured'), { code: 'ALERT_CONFIG_INVALID' }); },
    },
  });
  const original = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    const result = await processAsset(asset, harness.deps);
    assert.equal(result.status, 'ready', 'alert delivery failure does not fail satellite processing');
  } finally {
    console.error = original;
  }
  const failureLog = harness.logs.find((entry) => entry.errorCode === 'ALERT_CONFIG_INVALID');
  assert.ok(failureLog !== undefined);
  assert.equal(failureLog.status, 'failed');
  assert.equal(failureLog.sceneId, 'S2A_fresh');
  assert.ok(lines.some((line) => line.includes('"event":"alert_delivery_failed"') && line.includes('ALERT_CONFIG_INVALID')));
});

test('F-07: a pending-alert retry error is logged and keeps the short retry', async () => {
  const harness = deps({
    candidates: [candidate('S2A_fresh', '2026-12-04T00:00:00Z', 5)],
    outputs: { S2A_fresh: agriScene('S2A_fresh', '2026-12-04T00:00:00Z') },
    history: agriHistory(),
    overrides: { retryPendingAlerts: async () => { throw Object.assign(new Error('database unavailable'), { code: 'ALERT_DB_UNAVAILABLE' }); } },
  });
  const original = console.error;
  const lines: string[] = [];
  console.error = (line: string) => { lines.push(line); };
  try {
    await processAsset(asset, harness.deps);
  } finally {
    console.error = original;
  }
  assert.equal(harness.schedules[0]?.nextDelayHours, 24);
  const retryLog = harness.logs.find((entry) => entry.errorCode === 'ALERT_DB_UNAVAILABLE');
  assert.ok(retryLog !== undefined);
  assert.equal(retryLog.status, 'skipped');
  assert.ok(lines.some((line) => line.includes('"event":"alert_retry_failed"') && line.includes('ALERT_DB_UNAVAILABLE')));
});

test('case 10: a stale current observation makes no alert call, logs a stale skip and keeps the stored score', async () => {
  const later = new Date('2026-12-12T00:00:00Z');
  const harness = deps({
    candidates: [candidate('S2A_stale', '2026-12-04T00:00:00Z', 5)],
    outputs: { S2A_stale: agriScene('S2A_stale', '2026-12-04T00:00:00Z') },
    history: agriHistory(),
    now: later,
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'ready');
  assert.equal(result.errorCode, 'STALE_OBSERVATION');
  assert.equal(harness.alerts.length, 0, 'no alert is sent for stale data');
  const staleLog = harness.logs.find((entry) => entry.errorCode === 'STALE_OBSERVATION');
  assert.ok(staleLog !== undefined);
  assert.equal(staleLog.status, 'skipped');
  assert.match(staleLog.errorMessage ?? '', /2026-12-04/);
  assert.match(staleLog.errorMessage ?? '', /192\.0 hours/);
  assert.match(staleLog.errorMessage ?? '', /144-hour limit/);
  assert.equal('riskScore' in lastPatch(harness), false, 'stored risk score is preserved');
  assert.equal('sceneId' in lastPatch(harness), false, 'stored scene is preserved');
  assert.equal(lastPatch(harness).dataFreshness, 'stale');
  assert.equal(harness.schedules[0]?.nextDelayHours, 24);
});

test('case 11: an unusable current observation does not overwrite a previous non-zero risk score', async () => {
  const oldHistory: FixtureScene[] = [1, 2, 3].map((day) => ({ sceneId: `old${day}`, datetime: `2026-11-0${day}T00:00:00Z`, observedAt: `2026-11-0${day}T00:00:00Z`, cloudCover: 1, meanReflectance: 1, ndvi: 0.7, ndre: 0.45, isUsable: true }));
  const harness = deps({
    candidates: [candidate('S2B_cloudy', '2026-12-04T00:00:00Z', 65)],
    outputs: {},
    history: oldHistory,
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.status, 'ready');
  const patch = lastPatch(harness);
  assert.equal('riskScore' in patch, false);
  assert.equal('sceneId' in patch, false);
  assert.equal(patch.dataFreshness, 'stale');
  assert.equal(patch.lastUsableObservedAt, '2026-11-03T00:00:00Z');
  assert.equal(harness.alerts.length, 0);
});

test('case 11b: freshness distinguishes current, stale and unavailable', () => {
  const now = new Date('2026-12-04T02:00:00Z');
  assert.equal(assetFreshness(null, now, 144), 'unavailable');
  assert.equal(assetFreshness('2026-12-03T00:00:00Z', now, 144), 'current');
  assert.equal(assetFreshness('2026-11-01T00:00:00Z', now, 144), 'stale');
});

test('case 12: the worker passes capture date and observation age to the alert notification', async () => {
  const harness = deps({
    candidates: [candidate('S2A_fresh', '2026-12-04T00:00:00Z', 5)],
    outputs: { S2A_fresh: agriScene('S2A_fresh', '2026-12-04T00:00:00Z') },
    history: agriHistory(),
  });
  await processAsset(asset, harness.deps);
  assert.deepEqual(harness.alerts, [{ sceneId: 'S2A_fresh', observationDate: '2026-12-04', observationAgeHours: 2 }]);
});

test('regression: pending failed email retries force a short retry after an otherwise current run', async () => {
  const harness = deps({
    candidates: [candidate('S2A_fresh', '2026-12-04T00:00:00Z', 5)],
    outputs: { S2A_fresh: agriScene('S2A_fresh', '2026-12-04T00:00:00Z') },
    history: agriHistory(),
    retryResult: { attempted: 1, delivered: 0, failed: 1 },
  });
  await processAsset(asset, harness.deps);
  assert.equal(harness.retries, 1);
  assert.equal(harness.schedules[0]?.nextDelayHours, 24);
});

test('regression: a scene recorded as unusable never enters the usable baseline', async () => {
  const harness = deps({
    candidates: [candidate('S2A_clear', '2026-12-04T00:00:00Z', 5)],
    outputs: { S2A_clear: agriScene('S2A_clear', '2026-12-04T00:00:00Z') },
    history: [{ sceneId: 'S2B_cloudy', datetime: '2026-12-02T00:00:00Z', observedAt: '2026-12-02T00:00:00Z', cloudCover: 60, meanReflectance: 0, ndvi: 0.7, ndre: 0.45, isUsable: false }, ...agriHistory()],
  });
  const result = await processAsset(asset, harness.deps);
  assert.equal(result.result?.observationCount, 3, 'the unusable scene is excluded from the baseline count');
});
