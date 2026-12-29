import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dataFreshnessLabel, formatObservationCapture, normalizeDataFreshness, observationAgeLabel } from '../lib/freshness';

test('labels current, stale and unavailable data distinctly', () => {
  assert.equal(dataFreshnessLabel('current'), 'Current data');
  assert.equal(dataFreshnessLabel('stale'), 'Stale data');
  assert.equal(dataFreshnessLabel('unavailable'), 'Data unavailable');
  assert.equal(normalizeDataFreshness(undefined), 'unavailable');
  assert.equal(normalizeDataFreshness('unexpected'), 'unavailable');
});

test('formats the capture date in UTC and shows a fallback when unavailable', () => {
  assert.match(formatObservationCapture('2026-12-18T10:15:00Z'), /Dec 18, 2026/);
  assert.equal(formatObservationCapture(null), 'No usable observation');
  assert.equal(formatObservationCapture('not-a-date'), 'No usable observation');
});

test('shows observation age in hours and days', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  assert.equal(observationAgeLabel('2026-12-28T12:00:00Z', now), '12.0 hours old');
  assert.equal(observationAgeLabel('2026-12-18T00:00:00Z', now), '11.0 days old');
  assert.equal(observationAgeLabel(null, now), 'No usable observation');
});
