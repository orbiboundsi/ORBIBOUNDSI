import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AssetService, BackendError, type AssetRepository } from '@orbibound-ai/backend';
import type { MonitoredAsset, Database } from '@orbibound-ai/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getFarmEvidenceForUser } from '../lib/server/evidence';

const asset: MonitoredAsset = {
  id: 'asset-owner',
  user_id: 'owner-user',
  asset_name: 'Owner field',
  geo_boundary: {},
  risk_score: 0,
  processing_status: 'warming_up',
  refresh_frequency_days: 5,
  alert_threshold: 75,
  last_processed_at: null,
  last_scene_id: null,
  data_freshness: 'unavailable',
  last_usable_observed_at: null,
  last_error_at: null,
  last_error_message: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

class OwnerRepository implements AssetRepository {
  public async listByUser(): Promise<MonitoredAsset[]> { return [asset]; }
  public async findByUser(userId: string, assetId: string): Promise<MonitoredAsset | null> { return userId === 'owner-user' && assetId === asset.id ? asset : null; }
  public async create(): Promise<MonitoredAsset> { throw new Error('NOT_USED'); }
  public async update(): Promise<MonitoredAsset | null> { return null; }
  public async remove(): Promise<boolean> { return false; }
}

function rowsClient(): { client: SupabaseClient<Database>; queriedTables: string[] } {
  const queriedTables: string[] = [];
  const client = {
    from(table: string) {
      queriedTables.push(table);
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () => Promise.resolve({ data: [], error: null });
      return chain;
    },
  } as unknown as SupabaseClient<Database>;
  return { client, queriedTables };
}

test('evidence API denies another user before loading evidence rows and allows the owner', async () => {
  const service = new AssetService(new OwnerRepository());
  const forbiddenClient = {
    from() { throw new Error('EVIDENCE_QUERY_NOT_ALLOWED'); },
  } as unknown as SupabaseClient<Database>;

  await assert.rejects(
    getFarmEvidenceForUser({ userId: 'other-user', assetId: asset.id, service, client: forbiddenClient, maxObservationAgeHours: 144, baselineWindowDays: 90 }),
    (error: unknown) => error instanceof BackendError && error.code === 'ASSET_NOT_FOUND',
  );

  const { client, queriedTables } = rowsClient();
  const evidence = await getFarmEvidenceForUser({ userId: 'owner-user', assetId: asset.id, service, client, maxObservationAgeHours: 144, baselineWindowDays: 90 });
  assert.equal(evidence.assetId, asset.id);
  assert.equal(evidence.state, 'warming_up');
  assert.equal(queriedTables.filter((table) => table === 'asset_observations').length, 2);
  assert.equal(queriedTables.filter((table) => table === 'alert_history').length, 1);
});
