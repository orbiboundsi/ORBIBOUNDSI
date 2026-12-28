# Supabase Migration Synchronization Audit (`ORBIBOUNDSI`)

**Target Supabase Project:** `ORBIBOUNDSI production` (`thrgxznmblxtlzbicsrk`)  
**Policy:** Production `supabase_migrations.schema_migrations` was not modified. The 12 production-history migrations remain unchanged; one project-level bootstrap migration was added to the repository because clean replay needs an object that already exists in production but is absent from tracked creation history.

## 1. Source Provenance & Integrity

- **8 Existing GitHub Migrations:** All 8 SQL files previously in `supabase/migrations/` were compared against `supabase_migrations.schema_migrations.statements` using a whitespace/comment-normalized SQL equivalence check. All 8 are **100% SQL-equivalent** in the exact same execution order; only their filename version prefixes differed from the UTC timestamps recorded when applied to production. Their original GitHub file bytes are preserved unchanged under the production version prefixes.
- **4 Production-History Migrations:** Every entry in `supabase_migrations.schema_migrations` stores the exact executed SQL in its `statements text[]` column. All 4 previously missing migrations (`20261019072358`, `20261216071549`, `20261216071555`, `20261227111631`) were exported **verbatim** from `supabase_migrations.schema_migrations.statements` — no SQL was reconstructed or guessed.
- **1 Production-Sourced Replay Bootstrap:** `20261216071548_provision_rls_auto_enable.sql` was added from read-only production catalog evidence. Its function body matches `pg_get_functiondef(public.rls_auto_enable())`; its event trigger matches the observed `ensure_rls` catalog fields. Production already has these objects, but its migration history contains no creation migration. The new file is an additional repository migration and is **not** represented as an existing production-ledger row.
- **Hash integrity:** All 12 pre-existing migration-file SHA-256 values still match the values recorded in this audit. The new bootstrap has its own hash in the inventory below.

## 2. Ordering Rationale

In the clean repository replay order, `20261019072358_gate1_spatial_ref_sys_no_public_access.sql` remains at position **#8** — after `#7` (`20261010034912_h4_claim_warmup_assets.sql`) and before `#9` (`20261216065911_add_agriculture_observation_indices.sql`):

- **Upstream dependency:** `20261019072358` only revokes/grants table privileges on `public.spatial_ref_sys`, which is created by `CREATE EXTENSION IF NOT EXISTS postgis` in `#1` (`20261008110648_enable_extensions.sql`).
- **Downstream independence:** `#9` only alters `public.asset_observations` (created in `#6`) and has no dependency on `public.spatial_ref_sys` privileges.
- **RLS bootstrap ordering:** New replay step `#10`, `20261216071548_provision_rls_auto_enable.sql`, follows the existing 12/16 agriculture-index migration and immediately precedes `20261216071549_revoke_public_execute_on_security_definer_functions.sql` at step `#11`. The latter revokes privileges on `public.rls_auto_enable()` and therefore requires the function to exist. The bootstrap also creates the verified `ensure_rls` event trigger if absent and fails closed if a same-named trigger has different owner, enablement, event, tags, or function.
- PostgreSQL restricts event-trigger creation to superusers. The bootstrap therefore requires `current_user = 'postgres'`, matching the observed production owner, and fails rather than creating the trigger under a different owner.
- The function depends on PostgreSQL's built-in `plpgsql` language and `pg_event_trigger_ddl_commands()`/`format()` facilities. It has no extension membership. The local Supabase roles referenced by its ACL (`postgres`, `anon`, `authenticated`, `service_role`) are platform roles. The function body was copied from the production catalog; it was not invented or modified.

## 3. Migration-by-Migration Inventory & SHA-256 Hashes

The `#` column is the clean repository replay order. Step #10 is the new project-level bootstrap and is not an existing production-ledger migration; the remaining 12 files retain their original bytes and recorded production-history order.

| # | Repository Migration Filename | Previous GitHub Filename | SHA-256 (Committed File) | Source & Verification Notes |
|---|---|---|---|---|
| 1 | `20261008110648_enable_extensions.sql` | `20261008160000_enable_extensions.sql` | `2b99ac74e0efc31997d72cb87f7b4bc99ad1882199d8ad795795de956d32a9bc` | GitHub original bytes; exact SQL match with `schema_migrations.statements`. Enables `pgcrypto`, `postgis`, and `set_updated_at()`. |
| 2 | `20261008110651_create_monitored_assets.sql` | `20261008160100_create_monitored_assets.sql` | `8495939a9964ae8839304dabd1887c60292c6798d5ef0c3a9b4a62e38cd5a939` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Creates `monitored_assets`, indexes, trigger, and 4 RLS policies. |
| 3 | `20261008110653_create_processing_infrastructure.sql` | `20261008160200_create_processing_infrastructure.sql` | `45b98719d4676fea8b71298f53fc5a455b8ace663490a69a8a30cc4b5f0e4ade` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Creates `processing_logs`, `asset_schedules`, indexes, trigger, and RLS policies. |
| 4 | `20261008110655_create_alert_infrastructure.sql` | `20261008160300_create_alert_infrastructure.sql` | `662adf2bd264c8a9890424f49da9a241ecf1c3382b1f3394d4e29ffea6436813` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Creates `asset_alert_configs`, `alert_history`, indexes, trigger, and RLS policies. |
| 5 | `20261009054456_worker_claim_function.sql` | `20261009104500_worker_claim_function.sql` | `9760948755b1997c8daa5223ae61fe5d87bc04f7bf217dd1639f182e769c2728` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Creates `claim_due_asset_schedules` and grants execute to `service_role`. |
| 6 | `20261009074006_security_and_baseline_readiness.sql` | `20261009130000_security_and_baseline_readiness.sql` | `4e4064bd9fdb0ea614bc431f96edd902452f688d4cefd70715f51e9f5935a893` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Adds warm-up statuses, `asset_observations`, RLS, and tightens claim RPC grants. |
| 7 | `20261010034912_h4_claim_warmup_assets.sql` | `20261010090000_h4_claim_warmup_assets.sql` | `2749114bf3d5c1a837a1de57f3dfb6db9d2d536ccf05139740596e659c8664ef` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Includes `warming_up` and `ready` in `claim_due_asset_schedules`. |
| 8 | `20261019072358_gate1_spatial_ref_sys_no_public_access.sql` | *(production only)* | `0bce592d1186080b419bdd1bdcb23120f34a1293f8a5470ff9dcac000dd31bff` | Verbatim from `schema_migrations.statements`. Revokes `spatial_ref_sys` privileges and grants `SELECT` to `service_role` (note: `supabase_admin` ownership limits runtime effect). |
| 9 | `20261216065911_add_agriculture_observation_indices.sql` | `20261215120000_add_agriculture_observation_indices.sql` | `b6f9879e8faa33fd81780db346d54f5d34865c42245ab621486e655118e39d4a` | GitHub original bytes; SQL-equivalent (blank-line formatting diff only). Adds `ndvi`, `ndre`, `is_usable`, constraints, and index on `asset_observations`. |
| 10 | `20261216071548_provision_rls_auto_enable.sql` | *(new replay bootstrap)* | `fd9b2f895525dc9e3d7ec165c375e0e2177718aa86b77533c3624fadd182f0a0` | Production `pg_get_functiondef` and `pg_event_trigger` catalog evidence, retrieved read-only 2026-12-28. Creates the exact `SECURITY DEFINER` function, production ACL, and enabled `ensure_rls` trigger. Not an existing production-ledger entry. |
| 11 | `20261216071549_revoke_public_execute_on_security_definer_functions.sql` | *(production only)* | `af024cc1689684498a6b3d56a283fad219bbb4d84200fcf156e4e6e2d7d09c54` | Verbatim from `schema_migrations.statements`. Revokes execute on `rls_auto_enable()` and `st_estimatedextent(...)` overloads from `public, anon, authenticated`. |
| 12 | `20261216071555_revoke_api_access_spatial_ref_sys.sql` | *(production only)* | `ca46b98975c2f23751f8a4f189dd63e6167464061512efa9fbf09d2604058a8f` | Verbatim from `schema_migrations.statements`. Revokes `anon, authenticated` privileges on `public.spatial_ref_sys`. |
| 13 | `20261227111631_optimize_rls_initplan_policies.sql` | *(production only)* | `98d5675606171ad60d80fb4eb9a599747b8fae9b18f6517494dfe8776352be33` | Verbatim from `schema_migrations.statements`. Updates all 12 RLS policies to use `(select auth.uid())`, resolving all `auth_rls_initplan` performance lints. |

## 4. Replay Verification Status

- A complete fresh local replay was **not run**: this environment has no Supabase CLI, Docker, or PostgreSQL client, and the repository has no `supabase/config.toml`.
- No Supabase Preview Branch was created: Supabase Branching requires a paid Pro plan, and no upgrade or paid resource was authorized.
- Production was queried read-only for the exact function and event-trigger definitions. No production database or `schema_migrations` writes were made.
- The remaining validation gate is to replay all 13 repository migrations from scratch on an available fresh local Supabase stack (or a separately authorized preview environment) and verify the RLS trigger behavior, PostGIS ownership, `spatial_ref_sys`, and application RLS behavior before any merge decision.
