import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgricultureSignal, calculateNdre, calculateNdvi } from '../src/index.js';

function history(): Array<{ sceneId: string; observedAt: string; ndvi: number; ndre: number; cloudCover: number; isUsable: true }> {
  return [1, 2, 3].map((day) => ({ sceneId: `history-${day}`, observedAt: `2026-12-0${day}T00:00:00Z`, ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true as const }));
}

test('calculates Sentinel-2 NDVI and NDRE formulas', () => {
  assert.equal(calculateNdvi(0.8, 0.2), 0.6000000000000001);
  assert.equal(calculateNdre(0.8, 0.4), 0.3333333333333333);
  assert.equal(calculateNdvi(0, 0), null);
});

test('returns warming_up until three valid historical observations exist', () => {
  const result = buildAgricultureSignal(history().slice(0, 2), { sceneId: 'current', observedAt: '2026-12-04T00:00:00Z', ndvi: 0.4, ndre: 0.3, cloudCover: 5, isUsable: true }, 75);
  assert.equal(result.status, 'warming_up');
  assert.equal(result.riskScore, 0);
  assert.equal(result.observationCount, 2);
  assert.match(result.explanation, /Baseline is being built/);
});

test('confirms only a multi-index decline that crosses the threshold', () => {
  const result = buildAgricultureSignal(history(), { sceneId: 'current', observedAt: '2026-12-04T00:00:00Z', ndvi: 0.5, ndre: 0.35, cloudCover: 5, isUsable: true }, 50);
  assert.equal(result.status, 'ready');
  assert.equal(result.alertConfirmed, true);
  assert.equal(result.thresholdCrossed, true);
  assert.match(result.explanation, /Significant decline in crop health detected/);
});

test('does not confirm when NDRE does not support NDVI decline', () => {
  const result = buildAgricultureSignal(history(), { sceneId: 'current', observedAt: '2026-12-04T00:00:00Z', ndvi: 0.5, ndre: 0.44, cloudCover: 5, isUsable: true }, 50);
  assert.equal(result.alertConfirmed, false);
});

test('does not score a cloudy observation as usable', () => {
  const result = buildAgricultureSignal(history(), { sceneId: 'current', observedAt: '2026-12-04T00:00:00Z', ndvi: 0.5, ndre: 0.35, cloudCover: 40, isUsable: true }, 50);
  assert.equal(result.qualityStatus, 'insufficient_data');
  assert.equal(result.alertConfirmed, false);
  assert.equal(result.currentNdvi, null);
});
