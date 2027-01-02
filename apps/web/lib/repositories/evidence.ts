import type { SupabaseClient } from '@supabase/supabase-js';
import type { AlertHistory, AssetObservation, Database } from '@orbibound-ai/database';

type Client = SupabaseClient<Database>;

export interface AssetEvidenceRows {
  observations: AssetObservation[];
  alerts: AlertHistory[];
}

export async function loadEvidenceRows(client: Client, assetId: string): Promise<AssetEvidenceRows> {
  const [observations, alerts] = await Promise.all([
    client.from('asset_observations').select('*').eq('asset_id', assetId).order('scene_datetime', { ascending: false }).limit(100),
    client.from('alert_history').select('*').eq('asset_id', assetId).order('triggered_at', { ascending: false }).limit(10),
  ]);
  if (observations.error) throw observations.error;
  if (alerts.error) throw alerts.error;
  return { observations: observations.data ?? [], alerts: alerts.data ?? [] };
}
