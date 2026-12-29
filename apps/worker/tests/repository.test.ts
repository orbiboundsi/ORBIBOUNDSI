import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimDueAssets, loadRecordedSceneIds, nextRunAt } from '../src/repository.js';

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

test('next run time uses the short retry delay when given and the full refresh interval otherwise', () => {
  const now = new Date('2026-12-29T00:00:00Z');
  assert.equal(nextRunAt(now, 5, 24, 0).toISOString(), '2026-12-30T00:00:00.000Z');
  assert.equal(nextRunAt(now, 5, undefined, 0).toISOString(), '2027-01-03T00:00:00.000Z');
  // Jitter is added on top of the chosen delay (0 to 3 hours).
  const withJitter = nextRunAt(now, 5, 24, 3 * 3_600_000);
  assert.equal(withJitter.toISOString(), '2026-12-30T03:00:00.000Z');
  assert.ok(nextRunAt(now, 5, 24, 0).getTime() < nextRunAt(now, 5, undefined, 0).getTime());
});
