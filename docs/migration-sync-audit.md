# Supabase Migration Synchronization Audit (`ORBIBOUNDSI`)

**Target Supabase Project:** `ORBIBOUNDSI production` (`thrgxznmblxtlzbicsrk`)  
**Policy:** Production `supabase_migrations.schema_migrations` is **not** modified, deleted, reset, or rewritten. GitHub `supabase/migrations/` is aligned to the authoritative production migration history.

## 1. Source Provenance & Integrity

- **8 Existing GitHub Migrations:** All 8 SQL files previously in `supabase/migrations/` were compared against `supabase_migrations.schema_migrations.statements` using a whitespace/comment-normalized SQL equivalence check. All 8 are **100% SQL-equivalent** in the exact same execution order; only their filename version prefixes differed from the UTC timestamps recorded when applied to production. Their original GitHub file bytes are preserved unchanged under the production version prefixes.
- **4 Production-Only Migrations:** Every entry in `supabase_migrations.schema_migrations` stores the exact executed SQL in its `statements text[]` column. All 4 missing migrations (`20261019072358`, `20261216071549`, `20261216071555`, `20261227111631`) were exported **verbatim** from `supabase_migrations.schema_migrations.statements` — no SQL was reconstructed or guessed.

## 2. Ordering Rationale (`20261019072358`)

In chronological version order, `20261019072358_gate1_spatial_ref_sys_no_public_access.sql` sits at **position #8** — after `#7` (`20261010034912_h4_claim_warmup_assets.sql`) and before `#9` (`20261216065911_add_agriculture_observation_indices.sql`):

- **Upstream dependency:** `20261019072358` only revokes/grants table privileges on `public.spatial_ref_sys`, which is created by `CREATE EXTENSION IF NOT EXISTS postgis` in `#1` (`20261008110648_enable_extensions.sql`).
- **Downstream independence:** `#9` (`20261216065911`) only alters `public.asset_observations` (created in `#6` `20261009074006_security_and_baseline_readiness.sql`) and has no dependency on `public.spatial_ref_sys` privileges.
- Therefore, placing `20261019072358` at `#8` satisfies both strict chronological timestamp order and fresh-replay dependency order.

## 3. Migration-by-Migration Inventory & SHA-256 Hashes

| # | Aligned Filename | Previous GitHub Filename | SHA-256 (Committed File) | Source & Verification Notes |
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
| 10 | `20261216071549_revoke_public_execute_on_security_definer_functions.sql` | *(production only)* | `af024cc1689684498a6b3d56a283fad219bbb4d84200fcf156e4e6e2d7d09c54` | Verbatim from `schema_migrations.statements`. Revokes execute on `rls_auto_enable()` and `st_estimatedextent(...)` overloads from `public, anon, authenticated`. |
| 11 | `20261216071555_revoke_api_access_spatial_ref_sys.sql` | *(production only)* | `ca46b98975c2f23751f8a4f189dd63e6167464061512efa9fbf09d2604058a8f` | Verbatim from `schema_migrations.statements`. Revokes `anon, authenticated` privileges on `public.spatial_ref_sys`. |
| 12 | `20261227111631_optimize_rls_initplan_policies.sql` | *(production only)* | `98d5675606171ad60d80fb4eb9a599747b8fae9b18f6517494dfe8776352be33` | Verbatim from `schema_migrations.statements`. Updates all 12 RLS policies to use `(select auth.uid())`, resolving all `auth_rls_initplan` performance lints. |

## 4. Next Gate (Pending Review)

- Replay all 12 migrations from scratch on a temporary Supabase preview branch.
- Verify `spatial_ref_sys`, PostGIS ownership, and RLS behavior on the preview branch before any merge decision.
