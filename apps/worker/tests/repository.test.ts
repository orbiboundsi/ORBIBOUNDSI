import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimDueAssets, createAlertHistoryRepository, loadObservations, loadRecordedSceneIds, nextRunAt } from '../src/repository.js';

test('passes configured stale-lock duration to the claim RPC', async () => {
  let received: Record<string, unknown> | undefined;
  const client = {
    rpc: async (_name: string, args: Record<string, unknown>) => { received = args; return { data: [{ asset_id: 'asset-1', user_id: 'user-1', asset_name: 'Field', geo_boundary: { type: 'Polygon', coordinates: [] }, refresh_frequency_days: 5, alert_threshold: 75, locked_by: 'worker-a' }], error: null }; },
  } as unknown as Parameters<typeof claimDueAssets>[0];
  const assets = await claimDueAssets(client, 'worker-a', 25, 45);
  assert.deepEqual(received, { p_worker_id: 'worker-a', p_limit: 25, p_stale_after: '45 minutes' });
  assert.equal(assets[0]?.id, 'asset-1');
  assert.equal(assets[0]?.user_id, 'user-1');
  assert.equal(assets[0]?.asset_name, 'Field');
});

test('loads every processed scene ID, usable or unusable, with no is_usable filter', async () => {
  let selectedColumns: string | undefined;
  let filterColumn: string | undefined;
  const client = {
    from: (table: string) => {
      assert.equal(table, 'asset_observations');
      return {
        select: (columns: string) => {
          selectedColumns = columns;
          return { eq: async (column: string, value: string) => { filterColumn = column; assert.equal(value, 'asset-1'); return { data: [{ scene_id: 'usable-scene' }, { scene_id: 'cloudy-scene' }], error: null }; } };
        },
      };
    },
  } as unknown as Parameters<typeof loadRecordedSceneIds>[0];
  const ids = await loadRecordedSceneIds(client, 'asset-1');
  assert.equal(selectedColumns, 'scene_id');
  assert.equal(filterColumn, 'asset_id');
  assert.deepEqual([...ids].sort(), ['cloudy-scene', 'usable-scene']);
});

test('F-03: loadObservations loads the newest 100 usable rows and returns them oldest-first', async () => {
  const rows = Array.from({ length: 120 }, (_, index) => ({
    scene_id: `scene-${index}`,
    scene_datetime: new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString(),
    observed_at: new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString(),
    mean_reflectance: 1,
    ndvi: 0.5,
    ndre: 0.3,
    cloud_cover: 1,
    is_usable: true,
  }));
  let order: { column: string; options: unknown } | undefined;
  let limit: number | undefined;
  const query = {
    select: () => query,
    eq: () => query,
    order: (column: string, options: unknown) => { order = { column, options }; return query; },
    limit: async (value: number) => {
      limit = value;
      const newest = [...rows].sort((a, b) => b.scene_datetime.localeCompare(a.scene_datetime)).slice(0, value);
      return { data: newest, error: null };
    },
  };
  const client = { from: (table: string) => { assert.equal(table, 'asset_observations'); return query; } } as unknown as Parameters<typeof loadObservations>[0];
  const result = await loadObservations(client, 'asset-1');
  assert.deepEqual(order, { column: 'scene_datetime', options: { ascending: false } });
  assert.equal(limit, 100);
  assert.equal(result.length, 100);
  assert.equal(result[0]?.sceneId, 'scene-20', 'oldest of the newest 100 comes first');
  assert.equal(result.at(-1)?.sceneId, 'scene-119', 'newest row is included');
  assert.equal(result.some((scene) => scene.sceneId === 'scene-0'), false, 'oldest rows are not loaded');
});

test('F-06: updateDelivery is fenced on the claim attempt number and does not overwrite lease time', async () => {
  let values: Record<string, unknown> | undefined;
  const filters: Array<{ column: string; value: unknown }> = [];
  const query = {
    update: (input: Record<string, unknown>) => { values = input; return query; },
    eq: (column: string, value: unknown) => { filters.push({ column, value }); return query; },
    select: async () => ({ data: [], error: null }),
  };
  const client = { from: (table: string) => { assert.equal(table, 'alert_history'); return query; } } as unknown as Parameters<typeof createAlertHistoryRepository>[0];
  const repository = createAlertHistoryRepository(client);
  await assert.rejects(
    () => repository.updateDelivery('alert-1', { emailSent: true, emailError: null, emailMessageId: '<msg@example.test>', emailStatus: 'sent', attemptedAt: '2026-12-04T00:00:00Z', emailSentAt: '2026-12-04T00:00:00Z', expectedAttempts: 2 }),
    { code: 'ALERT_DELIVERY_FENCED' },
  );
  assert.deepEqual(filters, [{ column: 'id', value: 'alert-1' }, { column: 'email_attempts', value: 2 }]);
  assert.equal(values !== undefined && 'last_email_attempt_at' in values, false, 'database claim time is not overwritten by the worker clock');
});

test('updateDelivery saves the webhook delivery timestamp with the webhook state', async () => {
  let values: Record<string, unknown> | undefined;
  const query = {
    update: (input: Record<string, unknown>) => { values = input; return query; },
    eq: () => query,
    select: async () => ({ data: [{ id: 'alert-1' }], error: null }),
  };
  const client = { from: (table: string) => { assert.equal(table, 'alert_history'); return query; } } as unknown as Parameters<typeof createAlertHistoryRepository>[0];
  const repository = createAlertHistoryRepository(client);
  await repository.updateDelivery('alert-1', {
    webhookDelivered: true, webhookError: null, webhookDeliveredAt: '2026-12-04T00:00:00Z',
    emailSent: false, emailError: null, emailMessageId: null, emailStatus: 'pending',
    attemptedAt: '2026-12-04T00:00:00Z', emailSentAt: null, expectedAttempts: 1,
  });
  assert.equal(values?.webhook_delivered, true);
  assert.equal(values?.webhook_delivered_at, '2026-12-04T00:00:00Z');
  assert.equal(values?.email_status, 'pending');
});

test('next run time uses the short retry delay when given and the full refresh interval otherwise', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  assert.equal(nextRunAt(now, 5, 24, 0).toISOString(), '2026-12-30T00:00:00.000Z');
  assert.equal(nextRunAt(now, 5, undefined, 0).toISOString(), '2027-01-03T00:00:00.000Z');
  // Jitter is added on top of the chosen delay (0 to 3 hours).
  const withJitter = nextRunAt(now, 5, 24, 3 * 3_600_000);
  assert.equal(withJitter.toISOString(), '2026-12-30T03:00:00.000Z');
  assert.ok(nextRunAt(now, 5, 24, 0).getTime() < nextRunAt(now, 5, undefined, 0).getTime());
});
