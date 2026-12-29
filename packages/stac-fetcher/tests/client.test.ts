import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchSatelliteMetadata } from '../src/index.js';

const bbox = { minLng: 10, minLat: 20, maxLng: 11, maxLat: 21 };
const response = (status: number, payload: unknown): Response => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

function scene(id: string, datetime: string, cloudCover: number) {
  return { id, properties: { datetime, 'eo:cloud_cover': cloudCover }, assets: {} };
}

test('requests newest-first sort order and preserves the server order without cloud-cover reordering', async () => {
  let body: Record<string, unknown> | undefined;
  const result = await fetchSatelliteMetadata(
    { bbox, now: new Date('2026-10-08T00:00:00Z') },
    {
      apiUrl: 'https://example.invalid/search',
      fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return response(200, { features: [scene('scene-new-cloudy', '2026-10-07T00:00:00Z', 60), scene('scene-old-clear', '2026-10-06T00:00:00Z', 5)] });
      },
      sleep: async () => undefined,
    },
  );
  assert.equal(body?.sortby, '-properties.datetime');
  assert.deepEqual(result?.scenes.map((item) => item.id), ['scene-new-cloudy', 'scene-old-clear']);
});

test('honours an explicit oldest-first sort order', async () => {
  let body: Record<string, unknown> | undefined;
  await fetchSatelliteMetadata(
    { bbox, sortOrder: 'oldest', now: new Date('2026-10-08T00:00:00Z') },
    {
      apiUrl: 'https://example.invalid/search',
      fetchImpl: async (_url, init) => { body = JSON.parse(String(init?.body)) as Record<string, unknown>; return response(200, { features: [] }); },
      sleep: async () => undefined,
    },
  );
  assert.equal(body?.sortby, '+properties.datetime');
});

test('filters out scenes older than the freshness window before selection', async () => {
  const now = new Date('2026-12-29T00:00:00Z');
  let body: Record<string, unknown> | undefined;
  const result = await fetchSatelliteMetadata(
    { bbox, now, maxAgeHours: 144, limit: 20 },
    {
      apiUrl: 'https://example.invalid/search',
      fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return response(200, { features: [scene('fresh', '2026-12-27T00:00:00Z', 10), scene('too-old', '2026-12-20T00:00:00Z', 1), scene('after-now', '2026-12-30T00:00:00Z', 1)] });
      },
      sleep: async () => undefined,
    },
  );
  assert.equal(body?.datetime, '2026-12-23T00:00:00.000Z/2026-12-29T00:00:00.000Z');
  assert.deepEqual(result?.scenes.map((item) => item.id), ['fresh']);
});

test('maps 429 to STAC_RATE_LIMITED', async () => {
  await assert.rejects(() => fetchSatelliteMetadata({ bbox }, { apiUrl: 'https://example.invalid/search', maxRetries: 0, fetchImpl: async () => response(429, {}) }), { code: 'STAC_RATE_LIMITED' });
});
