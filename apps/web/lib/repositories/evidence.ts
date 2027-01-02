import type { SupabaseClient } from '@supabase/supabase-js';
import type { AlertHistory, AssetObservation, Database } from '@orbibound-ai/database';

type Client = SupabaseClient<Database>;

export interface AssetEvidenceRows {
  observations: AssetObservation[];
  usableObservations: AssetObservation[];
  alerts: AlertHistory[];
}

export async function loadEvidenceRows(client: Client, assetId: string): Promise<AssetEvidenceRows> {
  const [observations, usableObservations, alerts] = await Promise.all([
    client.from('asset_observations').select('*').eq('asset_id', assetId).order('scene_datetime', { ascending: false }).limit(100),
    // Match the worker history query: newest 100 usable observations, so cloudy rows cannot crowd out baseline rows.
    client.from('asset_observations').select('*').eq('asset_id', assetId).eq('is_usable', true).order('scene_datetime', { ascending: false }).limit(100),
    client.from('alert_history').select('*').eq('asset_id', assetId).order('triggered_at', { ascending: false }).limit(10),
  ]);
  if (observations.error) throw observations.error;
  if (usableObservations.error) throw usableObservations.error;
  if (alerts.error) throw alerts.error;
  return {
    observations: observations.data ?? [],
    usableObservations: usableObservations.data ?? [],
    alerts: alerts.data ?? [],
  };
}
