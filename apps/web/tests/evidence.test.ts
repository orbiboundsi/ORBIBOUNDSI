import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import type { AlertHistory, AssetObservation, MonitoredAsset } from '@orbibound-ai/database';
import { buildFarmEvidence, type BuildFarmEvidenceInput } from '../lib/evidence';
import { FarmEvidenceView } from '../components/farm-evidence-view';

const require = createRequire(import.meta.url);
// react-dom does not ship its own types in this workspace; the test only needs the server renderer.
const { renderToStaticMarkup } = require('react-dom/server') as { renderToStaticMarkup: (element: ReactElement) => string };

const NOW = new Date('2026-12-04T02:00:00Z');
const MAX_AGE_HOURS = 144;

const asset: MonitoredAsset = {
  id: 'asset-1',
  user_id: 'user-1',
  asset_name: 'North field',
  geo_boundary: {},
  risk_score: 78.4,
  processing_status: 'ready',
  refresh_frequency_days: 5,
  alert_threshold: 75,
  last_processed_at: '2026-12-04T02:00:00Z',
  last_scene_id: 'scene-current',
  data_freshness: 'current',
  last_usable_observed_at: '2026-12-04T00:00:00Z',
  last_error_at: null,
  last_error_message: null,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-12-04T02:00:00Z',
};

function observation(input: { id: string; sceneId: string; capturedAt: string; processedAt: string; ndvi: number | null; ndre: number | null; cloudCover?: number; isUsable?: boolean }): AssetObservation {
  return {
    id: input.id,
    asset_id: asset.id,
    scene_id: input.sceneId,
    scene_datetime: input.capturedAt,
    observed_at: input.capturedAt,
    mean_reflectance: 0.2,
    ndvi: input.ndvi,
    ndre: input.ndre,
    cloud_cover: input.cloudCover ?? 5,
    is_usable: input.isUsable ?? true,
    created_at: input.processedAt,
  };
}

function baselineObservations(): AssetObservation[] {
  return [
    observation({ id: 'obs-1', sceneId: 'scene-1', capturedAt: '2026-12-01T00:00:00Z', processedAt: '2026-12-01T03:00:00Z', ndvi: 0.7, ndre: 0.45 }),
    observation({ id: 'obs-2', sceneId: 'scene-2', capturedAt: '2026-12-02T00:00:00Z', processedAt: '2026-12-02T03:00:00Z', ndvi: 0.7, ndre: 0.45 }),
    observation({ id: 'obs-3', sceneId: 'scene-3', capturedAt: '2026-12-03T00:00:00Z', processedAt: '2026-12-03T03:00:00Z', ndvi: 0.7, ndre: 0.45 }),
  ];
}

function currentObservation(): AssetObservation {
  return observation({ id: 'obs-4', sceneId: 'scene-current', capturedAt: '2026-12-04T00:00:00Z', processedAt: '2026-12-04T02:00:00Z', ndvi: 0.595, ndre: 0.405 });
}

const alertRow: AlertHistory = {
  id: 'alert-1',
  asset_id: asset.id,
  scene_id: 'scene-current',
  risk_score: 78.4,
  threshold: 75,
  explanation: 'Significant decline in crop health detected. NDVI decreased 15.0% from the clean-image baseline, while NDRE decreased 10.0%.',
  dedupe_key: 'asset-1:scene-current:75',
  triggered_at: '2026-12-04T02:00:00Z',
  observation_date: '2026-12-04',
  observed_at: '2026-12-04T00:00:00Z',
  webhook_delivered: true,
  webhook_delivered_at: '2026-12-04T02:00:00Z',
  webhook_error: null,
  email_sent: true,
  email_error: null,
  email_status: 'sent',
  email_attempts: 1,
  last_email_attempt_at: '2026-12-04T02:00:00Z',
  email_sent_at: '2026-12-04T02:00:00Z',
  email_message_id: 'message-1',
};

function build(overrides: Partial<BuildFarmEvidenceInput> = {}): ReturnType<typeof buildFarmEvidence> {
  return buildFarmEvidence({
    asset,
    observations: [...baselineObservations(), currentObservation()],
    alerts: [alertRow],
    now: NOW,
    maxObservationAgeHours: MAX_AGE_HOURS,
    ...overrides,
  });
}

test('warming_up shows the missing baseline observations and never shows a risk score', () => {
  const warmingAsset: MonitoredAsset = { ...asset, processing_status: 'warming_up', risk_score: 0 };
  const observations = [
    observation({ id: 'obs-1', sceneId: 'scene-1', capturedAt: '2026-12-03T00:00:00Z', processedAt: '2026-12-03T03:00:00Z', ndvi: 0.7, ndre: 0.45 }),
    observation({ id: 'obs-2', sceneId: 'scene-current', capturedAt: '2026-12-04T00:00:00Z', processedAt: '2026-12-04T02:00:00Z', ndvi: 0.68, ndre: 0.44 }),
  ];
  const evidence = build({ asset: warmingAsset, observations, alerts: [] });

  assert.equal(evidence.state, 'warming_up');
  assert.equal(evidence.stateTitle, 'Warming up');
  assert.equal(evidence.riskScore, null);
  assert.equal(evidence.observationCount, 2);
  assert.equal(evidence.baselineObservationCount, 1);
  assert.equal(evidence.remainingObservationCount, 2);
  assert.match(evidence.stateMessage, /does not have enough valid baseline observations yet/);
  assert.match(evidence.stateMessage, /1 of 3 clean baseline observations/);
  assert.match(evidence.stateMessage, /2 more valid observations needed/);
  assert.equal(evidence.alert, null);

  const markup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence }));
  assert.match(markup, /data-state="warming_up"/);
  assert.match(markup, /Warming up/);
  assert.match(markup, /1 \/ 3/);
  assert.match(markup, /2 more valid observations still needed/);
  assert.doesNotMatch(markup, /data-testid="risk-score"/);
  assert.doesNotMatch(markup, /risk-high|risk-watch|risk-low/);
  assert.doesNotMatch(markup, /\/ 100/);
  assert.doesNotMatch(markup, /Healthy/i);
});

test('ready exposes current and baseline NDVI/NDRE, drops, explanation, risk score, timeline and freshness', () => {
  const evidence = build();

  assert.equal(evidence.state, 'ready');
  assert.equal(evidence.stateTitle, 'Evidence ready');
  assert.equal(evidence.riskScore, 78.4);
  assert.equal(evidence.observationCount, 4);
  assert.equal(evidence.baselineObservationCount, 3);
  assert.equal(evidence.remainingObservationCount, 0);
  assert.equal(evidence.ndvi.baseline, 0.7);
  assert.equal(evidence.ndvi.current, 0.595);
  assert.equal(evidence.ndvi.percentChange, -15);
  assert.equal(evidence.ndvi.direction, 'down');
  assert.match(evidence.ndvi.summary, /NDVI is down 15\.0% from the clean baseline/);
  assert.equal(evidence.ndre.baseline, 0.45);
  assert.equal(evidence.ndre.current, 0.405);
  assert.equal(evidence.ndre.percentChange, -10);
  assert.equal(evidence.ndre.direction, 'down');
  assert.match(evidence.ndre.summary, /NDRE is down 10\.0% from the clean baseline/);
  assert.equal(evidence.alert?.explanation, alertRow.explanation);
  assert.equal(evidence.freshness, 'current');
  assert.equal(evidence.freshnessLabel, 'Current data');
  assert.equal(evidence.observationAge, '2.0 hours old');
  assert.equal(evidence.timeline.length, 4);
  assert.equal(evidence.timeline[0]?.sceneId, 'scene-current');
  assert.equal(evidence.timeline[0]?.capturedAt, '2026-12-04T00:00:00Z');
  assert.equal(evidence.timeline[0]?.processedAt, '2026-12-04T02:00:00Z');

  const markup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence }));
  assert.match(markup, /data-state="ready"/);
  assert.match(markup, /data-testid="risk-score"/);
  assert.match(markup, /78\.4/);
  assert.match(markup, /data-testid="index-ndvi"/);
  assert.match(markup, /data-testid="index-ndre"/);
  assert.match(markup, /Clean baseline/);
  assert.match(markup, /0\.700/);
  assert.match(markup, /0\.595/);
  assert.match(markup, /0\.450/);
  assert.match(markup, /0\.405/);
  assert.match(markup, /NDVI is down 15\.0% from the clean baseline/);
  assert.match(markup, /NDRE is down 10\.0% from the clean baseline/);
  assert.match(markup, /Significant decline in crop health detected/);
  assert.match(markup, /data-testid="processing-timeline"/);
  assert.match(markup, /Captured/);
  assert.match(markup, /Processed/);
  assert.match(markup, /Dec 4, 2026/);
  assert.match(markup, /Current data/);
  assert.match(markup, /2\.0 hours old/);
  assert.match(markup, /data-testid="observation-count">4</);
  assert.doesNotMatch(markup, /Healthy/i);
});

test('insufficient_data has its own message and hides the risk score when valid observations are missing', () => {
  const observations = [
    observation({ id: 'obs-1', sceneId: 'scene-1', capturedAt: '2026-12-01T00:00:00Z', processedAt: '2026-12-01T03:00:00Z', ndvi: null, ndre: null, cloudCover: 80, isUsable: false }),
    observation({ id: 'obs-2', sceneId: 'scene-2', capturedAt: '2026-12-02T00:00:00Z', processedAt: '2026-12-02T03:00:00Z', ndvi: 0.7, ndre: 0.45 }),
  ];
  const evidence = build({ observations, alerts: [] });

  assert.equal(evidence.state, 'insufficient_data');
  assert.equal(evidence.stateTitle, 'Insufficient data');
  assert.equal(evidence.riskScore, null);
  assert.equal(evidence.observationCount, 1);
  assert.match(evidence.stateMessage, /Insufficient data/);
  assert.match(evidence.stateMessage, /1 valid observation/);
  assert.match(evidence.stateMessage, /at least 3 valid observations are needed/);
  assert.doesNotMatch(evidence.stateMessage, /Healthy/i);

  const markup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence }));
  assert.match(markup, /data-state="insufficient_data"/);
  assert.match(markup, /Insufficient data/);
  assert.match(markup, /at least 3 valid observations are needed before a risk score can be shown/);
  assert.doesNotMatch(markup, /data-testid="risk-score"/);
  assert.doesNotMatch(markup, /risk-high|risk-watch|risk-low/);
  assert.doesNotMatch(markup, /Healthy/i);
});

test('a ready status with missing usable observations falls back to insufficient_data instead of a score', () => {
  const evidence = build({
    asset: { ...asset, processing_status: 'ready', risk_score: 91 },
    observations: [
      observation({ id: 'obs-1', sceneId: 'scene-1', capturedAt: '2026-12-03T00:00:00Z', processedAt: '2026-12-03T03:00:00Z', ndvi: 0.7, ndre: 0.45 }),
      observation({ id: 'obs-2', sceneId: 'scene-2', capturedAt: '2026-12-04T00:00:00Z', processedAt: '2026-12-04T02:00:00Z', ndvi: 0.68, ndre: 0.44 }),
    ],
    alerts: [],
  });

  assert.equal(evidence.state, 'insufficient_data');
  assert.equal(evidence.riskScore, null);
  assert.match(evidence.stateMessage, /2 valid observations/);

  const markup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence }));
  assert.doesNotMatch(markup, /data-testid="risk-score"/);
  assert.match(markup, /before a risk score can be shown/);
});

test('ready without a confirmed alert shows a clear no-alert explanation', () => {
  const evidence = build({ alerts: [] });

  assert.equal(evidence.state, 'ready');
  assert.equal(evidence.alert, null);

  const markup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence }));
  assert.match(markup, /No alert has been raised for this field yet/);
});

test('stale and unavailable data use matching wording and never say Evidence ready or Current', () => {
  const stale = build({ now: new Date('2026-12-20T02:00:00Z') });

  assert.equal(stale.state, 'ready');
  assert.equal(stale.freshness, 'stale');
  assert.equal(stale.stateTitle, 'Stale observation data');
  assert.match(stale.stateMessage, /stale/);
  assert.doesNotMatch(stale.stateMessage, /Evidence ready|Current/);
  assert.equal(stale.riskScore, 78.4);

  const staleMarkup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence: stale }));
  assert.match(staleMarkup, /Stale observation data/);
  assert.match(staleMarkup, /Stale data/);
  assert.match(staleMarkup, /Latest \(stale\)/);
  assert.doesNotMatch(staleMarkup, /Evidence ready/);
  assert.doesNotMatch(staleMarkup, />Current</);
  assert.doesNotMatch(staleMarkup, /Current Sentinel/);

  const unavailable = build({ now: new Date('2026-12-03T23:00:00Z') });
  assert.equal(unavailable.state, 'ready');
  assert.equal(unavailable.freshness, 'unavailable');
  assert.equal(unavailable.stateTitle, 'Observation freshness unavailable');
  assert.doesNotMatch(unavailable.stateMessage, /Evidence ready|Current/);

  const unavailableMarkup = renderToStaticMarkup(createElement(FarmEvidenceView, { evidence: unavailable }));
  assert.match(unavailableMarkup, /Observation freshness unavailable/);
  assert.match(unavailableMarkup, /Data unavailable/);
  assert.match(unavailableMarkup, /Latest \(freshness unavailable\)/);
  assert.doesNotMatch(unavailableMarkup, /Evidence ready/);
  assert.doesNotMatch(unavailableMarkup, />Current</);
  assert.doesNotMatch(unavailableMarkup, /Current Sentinel/);
});
