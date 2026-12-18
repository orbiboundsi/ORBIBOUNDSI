import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimDueAssets } from '../src/repository.js';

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
