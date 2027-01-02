# Worker Operations Runbook

## Runtime contract

OrbiBound's worker is a bounded run-once process. A managed scheduler invokes it every 15 minutes:

```bash
pnpm --filter @orbibound-ai/worker start
```

A successful empty queue is a healthy no-op. A top-level configuration, Supabase, or claim failure exits non-zero so the managed scheduler can retry.

## Required server-side configuration

```text
NEXT_PUBLIC_SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
STAC_API_URL
STAC_COLLECTION
WORKER_ID
WORKER_MAX_ASSETS
WORKER_STALE_AFTER_MINUTES
```

Optional freshness and retry thresholds (approved initial defaults; positive integers):

```text
MAX_OBSERVATION_AGE_HOURS=144      # observations older than this are stale and cannot confirm a new alert
BASELINE_WINDOW_DAYS=90           # baseline observations must be captured within this window before the current capture
SHORT_RETRY_DELAY_HOURS=24        # next run when no current usable observation was recorded or an email retry is pending
ALERT_EMAIL_RETRY_WINDOW_HOURS=48 # how long after first detection a failed alert email may be retried
STAC_CANDIDATE_LIMIT=20           # newest-first STAC scenes requested per search
```

Never place `SUPABASE_SERVICE_ROLE_KEY` in client variables, commits, logs, or alert payloads.

## Scheduling policy

- Frequency: 15 minutes
- Invocation mode: managed scheduled invocation
- Maximum batch: 50 assets by default
- Stale lock recovery: 30 minutes by default
- Overlap: disable overlapping invocations when the scheduler provides that option
- Retry: use bounded platform retry for non-zero process exits

The database claim RPC is still authoritative. It uses row-level locking and `SKIP LOCKED`, so overlapping invocations cannot claim the same due schedule simultaneously.

### Freshness, retries and email delivery

- The worker runs every 15 minutes and claims schedules whose `next_run_at` is due. A 24-hour short retry (`SHORT_RETRY_DELAY_HOURS`) is therefore picked up by the first run after `next_run_at`, plus the existing 0-3 hour jitter.
- Full refresh (`refresh_frequency_days`) is only scheduled after a current usable observation is scored. No new usable scene, no unrecorded STAC scene, a stale observation or a processing failure schedules the short retry.
- If STAC returns only already-recorded scenes, the run is a normal `NO_NEW_USABLE_SCENE` skip. It is not an asset failure. The candidate search is one newest-first page of `STAC_CANDIDATE_LIMIT` scenes with no pagination. If every scene on that page is already recorded, older unrecorded scenes inside the window are not examined.
- Cloudy scenes are recorded as processed with `is_usable = false`. They are never selected again and never enter the usable baseline.
- An observation older than `MAX_OBSERVATION_AGE_HOURS` is logged as `STALE_OBSERVATION`, sends no alert, and keeps the last known risk score and scene. A capture timestamp more than 5 minutes after the evaluation clock is treated as invalid and unavailable.
- Dashboard freshness shows `current`, `stale` or `unavailable`. The worker recomputes freshness from the last usable observation on the failure path. The dashboard also computes display freshness from `last_usable_observed_at` and the current time, so a failing worker cannot keep a stale `current` badge.
- At the start of every worker run, a small cross-asset sweep retries pending or failed alert emails that are still inside `ALERT_EMAIL_RETRY_WINDOW_HOURS`. This does not depend on the asset refresh schedule. It also recovers rows left leased by a crashed worker after the 5-minute lease expires.
- Alert detection is one `alert_history` row per field and UTC observation date. Email delivery state is stored on that row. The email claim is leased with database time and increments `email_attempts`. The delivery result update is conditional on that attempt number, so a worker whose lease expired cannot overwrite a newer result. Email delivery is at-least-once: a timeout after the mail server accepted the message can produce a duplicate email on retry.
- Email enabled without SMTP settings is a configuration error (`ALERT_CONFIG_INVALID`), not a silent failed attempt. The webhook is sent before that error is raised, so a missing SMTP configuration cannot block or lose the webhook channel. The delivered webhook state (`webhook_delivered = true` with `webhook_delivered_at`) is saved on the alert row before the error is rethrown; the email stays pending for a later retry. Alert delivery, retry and persistence errors are logged as structured JSON events (`alert_delivery_failed`, `alert_retry_failed`, `alert_email_retry_failed`) with a stable code. Processor alert errors also write a `processing_logs` entry. A stale skip log uses a separate invalid-timestamp message when the capture timestamp cannot be parsed.

## Migration notes for 20261229120000_freshness_and_alert_reliability

- Apply during a low-traffic window. The backfill takes row locks and the unique index build blocks writes until it finishes. Re-runs drop and re-add check constraints, which revalidates the table under an exclusive lock.
- Re-runs check all new columns in each sentinel, including type and nullability. A partial manual add is repaired. An existing guarded column with a different type or nullability stops the migration before any backfill runs again. When all columns already exist with the expected definition, the one-time backfill is skipped. Lease timestamps use database time (`now()`). Backfill marks a capture more than 5 minutes in the future as `unavailable`, not `current`.
- There is no automatic down migration. Rollback steps are in the migration header comment and include dropping the rollout trigger and its function. Legacy duplicate `alert_history` rows that the migration set to `observation_date = NULL` cannot be restored automatically; their original UTC date mapping is lost unless re-derived from `asset_observations` by `(asset_id, scene_id)`. Stop the worker before rolling back code.
- During rollout, a `BEFORE INSERT` trigger fills `observation_date` and `observed_at` for rows inserted by an old worker without those columns, so new-worker dedupe and email retries can see them. A supplied `observed_at` value is kept when no matching observation row exists; the observation value is used only when the insert left it NULL. The database and web dashboard freshness limit is `MAX_OBSERVATION_AGE_HOURS` (default 144). The dashboard reads the value from the assets API and refreshes the badge once per minute.
- Generated database types (`packages/database/src/generated.ts`) are not updated in this PR. After the migration is applied to the target database, regenerate them with `npx supabase gen types typescript --project-id <project-ref> --schema public > packages/database/src/generated.ts` and remove the narrow casts. Do not merge generated types that expect columns production does not have yet.

## Run evidence

Every successful run emits `worker_run_finished` with:

- `runId`
- `workerId`
- start/end timestamps
- duration
- claimed count
- completed count
- failed count
- skipped count

Infrastructure failures emit `worker_run_failed` and return a non-zero exit status.

## Failure handling

### Failed asset

1. Inspect the asset's latest `processing_logs` row.
2. Check `error_code`, `error_message`, and schedule lock fields.
3. Confirm the next run is scheduled and the lock is cleared.
4. Allow the next managed invocation to retry.

### Stale lock

Do not edit lock fields manually in production. The claim RPC treats locks older than `WORKER_STALE_AFTER_MINUTES` as reclaimable.

### Scheduler failure

1. Check the managed scheduler execution history.
2. Check the worker exit status and structured run event.
3. Retry the invocation once through the platform's bounded retry mechanism.
4. If failures repeat, disable further retries temporarily and preserve the error evidence before changing configuration.

## Release smoke test

Use one safe due asset and verify:

1. The scheduler invokes the worker.
2. The worker claims the asset once.
3. Processing logs contain started and terminal entries.
4. The schedule lock is released.
5. The next run is scheduled with jitter.
6. A failure remains explainable and retryable.
7. No secret appears in logs.
