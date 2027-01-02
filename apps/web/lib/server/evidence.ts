import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@orbibound-ai/database';
import type { AssetService } from '@orbibound-ai/backend';
import { buildFarmEvidence, type FarmEvidence } from '../evidence';
import { loadEvidenceRows } from '../repositories/evidence';

export interface FarmEvidenceRequestInput {
  userId: string;
  assetId: string;
  service: Pick<AssetService, 'get'>;
  client: SupabaseClient<Database>;
  now?: Date;
  maxObservationAgeHours: number;
  baselineWindowDays: number;
}

export async function getFarmEvidenceForUser(input: FarmEvidenceRequestInput): Promise<FarmEvidence> {
  const asset = await input.service.get(input.userId, input.assetId);
  const rows = await loadEvidenceRows(input.client, asset.id);
  return buildFarmEvidence({
    asset,
    observations: rows.observations,
    usableObservations: rows.usableObservations,
    alerts: rows.alerts,
    now: input.now ?? new Date(),
    maxObservationAgeHours: input.maxObservationAgeHours,
    baselineWindowDays: input.baselineWindowDays,
  });
}
