-- P0: agriculture observations for explainable Sentinel-2 NDVI/NDRE signals.
-- Existing scene_datetime, observed_at, cloud_cover, and mean_reflectance fields remain
-- backward-compatible with the original ingestion path.

ALTER TABLE public.asset_observations
  ADD COLUMN IF NOT EXISTS ndvi double precision,
  ADD COLUMN IF NOT EXISTS ndre double precision,
  ADD COLUMN IF NOT EXISTS is_usable boolean NOT NULL DEFAULT false;

ALTER TABLE public.asset_observations
  DROP CONSTRAINT IF EXISTS asset_observations_ndvi_range,
  DROP CONSTRAINT IF EXISTS asset_observations_ndre_range,
  DROP CONSTRAINT IF EXISTS asset_observations_indices_consistency;

ALTER TABLE public.asset_observations
  ADD CONSTRAINT asset_observations_ndvi_range
    CHECK (ndvi IS NULL OR (ndvi >= -1 AND ndvi <= 1)),
  ADD CONSTRAINT asset_observations_ndre_range
    CHECK (ndre IS NULL OR (ndre >= -1 AND ndre <= 1)),
  ADD CONSTRAINT asset_observations_indices_consistency
    CHECK (is_usable = false OR (ndvi IS NOT NULL AND ndre IS NOT NULL));

CREATE INDEX IF NOT EXISTS asset_observations_asset_usable_date_idx
  ON public.asset_observations (asset_id, is_usable, observed_at DESC);

COMMENT ON COLUMN public.asset_observations.ndvi IS 'Sentinel-2 NDVI: (B08 - B04) / (B08 + B04).';
COMMENT ON COLUMN public.asset_observations.ndre IS 'Sentinel-2 NDRE MVP policy: (B08 - B05) / (B08 + B05), with B05 resampled to the B08 grid.';
COMMENT ON COLUMN public.asset_observations.is_usable IS 'True only when required bands, cloud/quality gates, and finite index values pass.';
