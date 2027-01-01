-- Phase 1: satellite observation freshness and alert delivery reliability.
-- Apply this migration BEFORE deploying the matching worker and web release.
-- The migration is additive. It never deletes alert history rows. It is safe to re-run:
-- column additions, constraints, indexes and functions are idempotent, and the one-time
-- backfills only run when the new columns do not exist yet.
--
-- Maintenance notes:
--   * Run during a low-traffic window. Adding columns is fast, but the backfill UPDATE takes row
--     locks and the unique index build takes a SHARE lock that blocks writes until it finishes.
--   * The DROP CONSTRAINT / ADD CONSTRAINT blocks outside the DO block revalidate the full table
--     under an ACCESS EXCLUSIVE lock on every re-run. On large tables, schedule a maintenance
--     window for the first apply or the re-run.
--   * Re-run checks all new columns in each sentinel. A partial manual add is detected and the
--     missing columns are added.
--
-- Rollback notes (manual, by an operator):
--   * There is no automatic down migration. Before rolling back code, stop the worker so no new
--     writes use the new columns or RPC.
--   * Legacy alert_history duplicate rows that were assigned observation_date = NULL to satisfy the
--     unique index CANNOT be restored from this migration; their original UTC date mapping is lost
--     unless it is re-derived from public.asset_observations by (asset_id, scene_id).
--   * To remove the schema objects, run in this order: DROP TRIGGER IF EXISTS
--     alert_history_set_observation_fields ON public.alert_history; DROP FUNCTION IF EXISTS
--     public.set_alert_history_observation_fields(); DROP FUNCTION IF EXISTS
--     public.claim_alert_email_attempt(uuid, interval); DROP INDEX IF EXISTS
--     public.alert_history_pending_email_idx; DROP INDEX IF EXISTS
--     public.alert_history_asset_observation_date_uidx; ALTER TABLE public.alert_history DROP
--     CONSTRAINT IF EXISTS alert_history_email_attempts_non_negative, DROP CONSTRAINT IF EXISTS
--     alert_history_email_status_allowed, DROP COLUMN IF EXISTS email_message_id, DROP COLUMN IF
--     EXISTS email_sent_at, DROP COLUMN IF EXISTS last_email_attempt_at, DROP COLUMN IF EXISTS
--     email_attempts, DROP COLUMN IF EXISTS email_status, DROP COLUMN IF EXISTS observed_at, DROP
--     COLUMN IF EXISTS observation_date; ALTER TABLE public.monitored_assets DROP CONSTRAINT IF
--     EXISTS monitored_assets_data_freshness_allowed, DROP COLUMN IF EXISTS data_freshness, DROP
--     COLUMN IF EXISTS last_usable_observed_at. Review alert_history_dedupe_key_uidx and the old
--     worker code before deploying a rollback. Keep a backup before dropping columns.

-- ---------------------------------------------------------------------------
-- 1. Column additions and one-time backfills.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  had_asset_freshness boolean;
  had_alert_delivery boolean;
BEGIN
  -- 1a. Asset freshness state derived from the newest usable observation.
  -- Check both new columns so a partial manual add still completes the missing sibling.
  SELECT count(*) = 2 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'monitored_assets'
      AND column_name IN ('data_freshness', 'last_usable_observed_at')
  INTO had_asset_freshness;

  IF NOT had_asset_freshness THEN
    ALTER TABLE public.monitored_assets
      ADD COLUMN IF NOT EXISTS last_usable_observed_at timestamptz,
      ADD COLUMN IF NOT EXISTS data_freshness varchar(12) NOT NULL DEFAULT 'unavailable';

    -- Backfill the newest usable observation per asset. The 144 hour cut-off mirrors the approved
    -- default MAX_OBSERVATION_AGE_HOURS; the worker recomputes freshness with its configured value.
    -- A capture more than 5 minutes in the future is invalid and must not be current (F-01).
    UPDATE public.monitored_assets a
    SET last_usable_observed_at = latest.observed_at,
        data_freshness = CASE
          WHEN latest.observed_at > now() + interval '5 minutes' THEN 'unavailable'
          WHEN latest.observed_at >= now() - interval '144 hours' THEN 'current'
          ELSE 'stale'
        END
    FROM (
      SELECT o.asset_id, max(o.observed_at) AS observed_at
      FROM public.asset_observations o
      WHERE o.is_usable = true
      GROUP BY o.asset_id
    ) latest
    WHERE a.id = latest.asset_id;
  END IF;

  -- 1b. Alert history: separate detection state from email delivery state.
  -- Check all seven new columns so a partial manual add is repaired.
  SELECT count(*) = 7 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'alert_history'
      AND column_name IN ('observation_date', 'observed_at', 'email_status', 'email_attempts', 'last_email_attempt_at', 'email_sent_at', 'email_message_id')
  INTO had_alert_delivery;

  IF NOT had_alert_delivery THEN
    ALTER TABLE public.alert_history
      ADD COLUMN IF NOT EXISTS observation_date date,
      ADD COLUMN IF NOT EXISTS observed_at timestamptz,
      ADD COLUMN IF NOT EXISTS email_status varchar(12) NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS email_attempts integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS last_email_attempt_at timestamptz,
      ADD COLUMN IF NOT EXISTS email_sent_at timestamptz,
      ADD COLUMN IF NOT EXISTS email_message_id text;

    -- Backfill observation timestamp and UTC observation date from the recorded scene.
    UPDATE public.alert_history h
    SET observed_at = o.observed_at,
        observation_date = (o.observed_at AT TIME ZONE 'UTC')::date
    FROM public.asset_observations o
    WHERE o.asset_id = h.asset_id
      AND o.scene_id = h.scene_id
      AND h.observation_date IS NULL;

    -- Fallback when the observation row is missing: UTC calendar date of the alert trigger time.
    UPDATE public.alert_history
    SET observation_date = (triggered_at AT TIME ZONE 'UTC')::date
    WHERE observation_date IS NULL;

    -- Backfill delivery state for rows written before this migration.
    -- email_sent_at is approximate for legacy rows: the trigger time is the only recorded timestamp.
    UPDATE public.alert_history
    SET email_status = CASE
          WHEN email_sent THEN 'sent'
          WHEN email_error IS NOT NULL THEN 'failed'
          ELSE 'skipped'
        END,
        email_attempts = CASE
          WHEN email_sent OR email_error IS NOT NULL THEN GREATEST(email_attempts, 1)
          ELSE email_attempts
        END,
        last_email_attempt_at = CASE
          WHEN email_sent OR email_error IS NOT NULL THEN COALESCE(last_email_attempt_at, triggered_at)
          ELSE last_email_attempt_at
        END,
        email_sent_at = CASE
          WHEN email_sent THEN COALESCE(email_sent_at, triggered_at)
          ELSE email_sent_at
        END;

    -- Keep every historical alert row. When old rows already share a field and UTC observation date,
    -- the best delivered row (or earliest row) keeps the observation_date. Later duplicates keep
    -- their history but get observation_date = NULL so the unique index accepts the data without deletion.
    WITH ranked AS (
      SELECT id,
             row_number() OVER (
               PARTITION BY asset_id, observation_date
               ORDER BY (email_sent OR webhook_delivered) DESC, triggered_at ASC, id ASC
             ) AS rn
      FROM public.alert_history
      WHERE observation_date IS NOT NULL
    )
    UPDATE public.alert_history h
    SET observation_date = NULL
    FROM ranked r
    WHERE h.id = r.id
      AND r.rn > 1;
  END IF;
END $$;

ALTER TABLE public.monitored_assets
  DROP CONSTRAINT IF EXISTS monitored_assets_data_freshness_allowed;

ALTER TABLE public.monitored_assets
  ADD CONSTRAINT monitored_assets_data_freshness_allowed
  CHECK (data_freshness IN ('current', 'stale', 'unavailable'));

ALTER TABLE public.alert_history
  DROP CONSTRAINT IF EXISTS alert_history_email_status_allowed;

ALTER TABLE public.alert_history
  ADD CONSTRAINT alert_history_email_status_allowed
  CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped'));

ALTER TABLE public.alert_history
  DROP CONSTRAINT IF EXISTS alert_history_email_attempts_non_negative;

ALTER TABLE public.alert_history
  ADD CONSTRAINT alert_history_email_attempts_non_negative
  CHECK (email_attempts >= 0);

-- ---------------------------------------------------------------------------
-- 2. Dedupe and pending-delivery indexes.
-- ---------------------------------------------------------------------------
-- Plain unique index (NULL observation dates are distinct). One alert row per field and UTC observation date.
CREATE UNIQUE INDEX IF NOT EXISTS alert_history_asset_observation_date_uidx
  ON public.alert_history (asset_id, observation_date);

CREATE INDEX IF NOT EXISTS alert_history_pending_email_idx
  ON public.alert_history (asset_id, triggered_at)
  WHERE email_sent = false AND email_status IN ('pending', 'failed');

-- ---------------------------------------------------------------------------
-- 2b. Rollout hardening: fill observation fields for rows written by an old worker.
-- ---------------------------------------------------------------------------
-- During rollout an old worker can insert alert_history without the new columns, which would leave
-- observation_date NULL and hide the row from new-worker dedupe and email retries. Fill the capture
-- date from asset_observations (fallback: UTC date of triggered_at) when the insert leaves it NULL.
CREATE OR REPLACE FUNCTION public.set_alert_history_observation_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.observation_date IS NULL THEN
    SELECT (o.observed_at AT TIME ZONE 'UTC')::date, o.observed_at
      INTO NEW.observation_date, NEW.observed_at
    FROM public.asset_observations o
    WHERE o.asset_id = NEW.asset_id
      AND o.scene_id = NEW.scene_id
    LIMIT 1;
    IF NEW.observation_date IS NULL THEN
      NEW.observation_date := (COALESCE(NEW.triggered_at, now()) AT TIME ZONE 'UTC')::date;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS alert_history_set_observation_fields ON public.alert_history;

CREATE TRIGGER alert_history_set_observation_fields
  BEFORE INSERT ON public.alert_history
  FOR EACH ROW
  EXECUTE FUNCTION public.set_alert_history_observation_fields();

-- ---------------------------------------------------------------------------
-- 3. Leased email attempt claim (compare-and-swap in one statement).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_alert_email_attempt(
  p_alert_id uuid,
  p_lease interval DEFAULT interval '5 minutes'
)
RETURNS SETOF public.alert_history
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  -- last_email_attempt_at is timestamptz. Compare and write it with database time (now()) so lease
  -- expiry does not depend on the worker clock or the session time zone. The incremented
  -- email_attempts value is the fence token for updateDelivery.
  UPDATE public.alert_history
  SET email_status = 'pending',
      email_attempts = email_attempts + 1,
      last_email_attempt_at = now()
  WHERE id = p_alert_id
    AND email_sent = false
    AND email_status IN ('pending', 'failed')
    AND (last_email_attempt_at IS NULL OR last_email_attempt_at < now() - p_lease)
  RETURNING *;
$$;

REVOKE ALL ON FUNCTION public.claim_alert_email_attempt(uuid, interval) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.claim_alert_email_attempt(uuid, interval) FROM anon;
REVOKE EXECUTE ON FUNCTION public.claim_alert_email_attempt(uuid, interval) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.claim_alert_email_attempt(uuid, interval) TO service_role;

COMMENT ON COLUMN public.monitored_assets.last_usable_observed_at IS 'Capture timestamp of the newest usable (is_usable = true) observation on record.';
COMMENT ON COLUMN public.monitored_assets.data_freshness IS 'current = newest usable observation within the configured max age; stale = older; unavailable = no usable observation.';
COMMENT ON COLUMN public.alert_history.observation_date IS 'UTC calendar date (YYYY-MM-DD) of the satellite capture used for daily alert deduplication. NULL on legacy duplicate rows kept for history.';
COMMENT ON COLUMN public.alert_history.observed_at IS 'UTC capture timestamp of the satellite scene used for observation-age display and email retries.';
COMMENT ON COLUMN public.alert_history.email_status IS 'Delivery status only: pending, sent, failed or skipped. Alert detection state is the row itself.';
COMMENT ON COLUMN public.alert_history.email_message_id IS 'Provider message ID returned by the mail server where available.';
