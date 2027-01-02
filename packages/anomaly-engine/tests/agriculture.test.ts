import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgricultureSignal, calculateNdre, calculateNdvi, DEFAULT_MAX_OBSERVATION_AGE_HOURS, FUTURE_OBSERVATION_TOLERANCE_MINUTES, observationAgeHours, observationDateUtc } from '../src/index.js';
import type { AgricultureSignalOptions, VegetationObservation } from '../src/index.js';

// Fixture clock: one hour after the fixture "current" capture on 2026-12-04.
const FIXTURE_NOW = new Date('2026-12-04T01:00:00Z');

function history(): Array<{ sceneId: string; observedAt: string; ndvi: number; ndre: number; cloudCover: number; isUsable: true }> {
  return [1, 2, 3].map((day) => ({ sceneId: `history-${day}`, observedAt: `2026-12-0${day}T00:00:00Z`, ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true as const }));
}

function current(overrides: Partial<VegetationObservation> = {}): VegetationObservation {
  return { sceneId: 'current', observedAt: '2026-12-04T00:00:00Z', ndvi: 0.5, ndre: 0.35, cloudCover: 5, isUsable: true, ...overrides };
}

function evaluate(historical: VegetationObservation[], latest: VegetationObservation, threshold = 50, options: AgricultureSignalOptions = {}) {
  return buildAgricultureSignal(historical, latest, threshold, { now: FIXTURE_NOW, ...options });
}

test('calculates Sentinel-2 NDVI and NDRE formulas', () => {
  assert.equal(calculateNdvi(0.8, 0.2), 0.6000000000000001);
  assert.equal(calculateNdre(0.8, 0.4), 0.3333333333333333);
  assert.equal(calculateNdvi(0, 0), null);
});

test('returns warming_up until three valid historical observations exist', () => {
  const result = evaluate(history().slice(0, 2), current());
  assert.equal(result.status, 'warming_up');
  assert.equal(result.riskScore, 0);
  assert.equal(result.observationCount, 2);
  assert.match(result.explanation, /Baseline is being built/);
});

test('confirms only a multi-index decline that crosses the threshold', () => {
  const result = evaluate(history(), current());
  assert.equal(result.status, 'ready');
  assert.equal(result.alertConfirmed, true);
  assert.equal(result.thresholdCrossed, true);
  assert.equal(result.dataFreshness, 'current');
  assert.match(result.explanation, /Significant decline in crop health detected/);
  assert.match(result.explanation, /Data age|hours old at evaluation time/);
});

test('does not confirm when NDRE does not support NDVI decline', () => {
  const result = evaluate(history(), current({ ndre: 0.44 }));
  assert.equal(result.alertConfirmed, false);
});

test('does not score a cloudy observation as usable', () => {
  const result = evaluate(history(), current({ cloudCover: 40 }));
  assert.equal(result.qualityStatus, 'insufficient_data');
  assert.equal(result.alertConfirmed, false);
  assert.equal(result.currentNdvi, null);
  assert.equal(result.dataFreshness, 'unavailable');
});

// --- Freshness and baseline tests (audit cases 1-6) ---

test('case 1: observation older than max age is stale and cannot confirm an alert', () => {
  const result = evaluate(history(), current(), 50, { now: new Date('2026-12-10T02:00:00Z') });
  assert.equal(result.alertConfirmed, false);
  assert.equal(result.thresholdCrossed, false);
  assert.equal(result.qualityStatus, 'stale');
  assert.equal(result.dataFreshness, 'stale');
  assert.ok(result.riskScore > 0, 'risk score is still reported as evidence for the old observation');
});

test('case 2: boundary at exactly max age is current; one hour past it is stale', () => {
  const observedAt = '2026-12-04T00:00:00Z';
  const atBoundary = new Date(new Date(observedAt).getTime() + DEFAULT_MAX_OBSERVATION_AGE_HOURS * 3_600_000);
  const justInside = new Date(atBoundary.getTime() - 3_600_000);
  const justOutside = new Date(atBoundary.getTime() + 3_600_000);
  const insideResult = evaluate(history(), current({ observedAt }), 50, { now: justInside });
  const boundaryResult = evaluate(history(), current({ observedAt }), 50, { now: atBoundary });
  const outsideResult = evaluate(history(), current({ observedAt }), 50, { now: justOutside });
  assert.equal(insideResult.dataFreshness, 'current');
  assert.equal(insideResult.alertConfirmed, true);
  assert.equal(boundaryResult.dataFreshness, 'current');
  assert.equal(boundaryResult.alertConfirmed, true);
  assert.equal(boundaryResult.observationAgeHours, 144);
  assert.equal(outsideResult.dataFreshness, 'stale');
  assert.equal(outsideResult.alertConfirmed, false);
});

test('case 3: old observation outside the limit does not alert and the explanation states the age', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  const result = evaluate(history(), current(), 50, { now });
  assert.equal(result.alertConfirmed, false);
  assert.equal(result.status, 'ready');
  assert.equal(result.dataFreshness, 'stale');
  assert.match(result.explanation, /2026-12-04/);
  assert.match(result.explanation, /192\.0 hours/);
  assert.match(result.explanation, /older than the 144-hour maximum observation age/);
});

test('case 4: baseline observations older than the baseline window are excluded', () => {
  const oldHistory = [1, 2, 3].map((day) => ({ sceneId: `old-${day}`, observedAt: `2026-08-0${day}T00:00:00Z`, ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true }));
  const result = evaluate(oldHistory, current());
  assert.equal(result.observationCount, 0);
  assert.equal(result.status, 'warming_up');
  assert.equal(result.alertConfirmed, false);
  assert.equal(result.riskScore, 0);
});

test('case 4b: baseline window is configurable', () => {
  const oldHistory = [1, 2, 3].map((day) => ({ sceneId: `old-${day}`, observedAt: `2026-08-0${day}T00:00:00Z`, ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true }));
  const result = evaluate(oldHistory, current(), 50, { baselineWindowDays: 180 });
  assert.equal(result.observationCount, 3);
  assert.equal(result.alertConfirmed, true);
});

test('case 5: two baseline observations on the same UTC capture date count as one', () => {
  const sameDayHistory: VegetationObservation[] = [
    { sceneId: 'tile-a', observedAt: '2026-12-01T10:00:00Z', ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true },
    { sceneId: 'tile-b', observedAt: '2026-12-01T11:00:00Z', ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true },
    { sceneId: 'tile-c', observedAt: '2026-12-02T10:00:00Z', ndvi: 0.7, ndre: 0.45, cloudCover: 5, isUsable: true },
  ];
  const result = evaluate(sameDayHistory, current());
  assert.equal(result.observationCount, 2);
  assert.equal(result.status, 'warming_up');
  assert.equal(result.alertConfirmed, false);
});

test('case 5b: same-day baseline duplicate uses a deterministic tie-breaker', () => {
  const sameDayHistory: VegetationObservation[] = [
    { sceneId: 'tile-a', observedAt: '2026-12-01T10:00:00Z', ndvi: 0.9, ndre: 0.45, cloudCover: 5, isUsable: true },
    { sceneId: 'tile-b', observedAt: '2026-12-01T12:00:00Z', ndvi: 0.6, ndre: 0.45, cloudCover: 5, isUsable: true },
    ...history().slice(1),
  ];
  const first = evaluate(sameDayHistory, current());
  const second = evaluate([...sameDayHistory].reverse(), current());
  assert.equal(first.observationCount, 3);
  assert.equal(first.baselineNdvi, second.baselineNdvi, 'result does not depend on input order');
  // The later capture (tile-b, observedAt 12:00) wins the day.
  assert.equal(first.observationCount, 3);
  assert.ok(Math.abs((first.baselineNdvi ?? 0) - (0.6 + 0.7 + 0.7) / 3) < 1e-6);
});

test('F-01: a future capture timestamp is unavailable and cannot confirm an alert', () => {
  const futureNow = new Date('2026-12-04T00:00:00Z');
  // Ten minutes ahead of the evaluation clock: beyond the five-minute clock-skew tolerance.
  const future = current({ observedAt: '2026-12-04T00:10:00Z' });
  assert.equal(observationAgeHours(future.observedAt, futureNow), null);
  const result = buildAgricultureSignal(history(), future, 50, { now: futureNow });
  assert.equal(result.dataFreshness, 'unavailable');
  assert.equal(result.qualityStatus, 'insufficient_data');
  assert.equal(result.thresholdCrossed, false);
  assert.equal(result.alertConfirmed, false);
  assert.equal(result.observationAgeHours, null);

  // Four minutes ahead is inside the clock-skew tolerance and stays current.
  const skewed = current({ observedAt: '2026-12-04T00:04:00Z' });
  const skewedAge = observationAgeHours(skewed.observedAt, futureNow);
  assert.ok(skewedAge !== null && skewedAge >= 0 && skewedAge <= FUTURE_OBSERVATION_TOLERANCE_MINUTES / 60);
  const skewedResult = buildAgricultureSignal(history(), skewed, 50, { now: futureNow });
  assert.equal(skewedResult.dataFreshness, 'current');
  assert.equal(skewedResult.alertConfirmed, true);
});

test('F-10 helper: an invalid timestamp has no observation date', () => {
  assert.equal(observationDateUtc('not-a-date'), null);
  assert.equal(observationDateUtc('2026-12-04T23:30:00Z'), '2026-12-04');
});

test('case 6: cloud cover at 20% is usable and 20.01% is not', () => {
  const atLimit = evaluate(history(), current({ cloudCover: 20 }));
  const overLimit = evaluate(history(), current({ cloudCover: 20.01 }));
  assert.equal(atLimit.dataFreshness, 'current');
  assert.equal(atLimit.qualityStatus, 'pass');
  assert.equal(atLimit.alertConfirmed, true);
  assert.equal(overLimit.dataFreshness, 'unavailable');
  assert.equal(overLimit.qualityStatus, 'insufficient_data');
  assert.equal(overLimit.alertConfirmed, false);
});
