# OrbiBound AI

AI and satellite crop-health monitoring for commercial agriculture.

OrbiBound compares current Sentinel-2 NDVI and NDRE values with a clean historical baseline. It flags significant crop-health decline and shows the evidence behind every score: observation date, cloud cover, baseline value, current value, and change. It does not diagnose disease or pests.

## Current status

The MVP is in active development. The database foundation, satellite scene pipeline, scoring logic, and web app shell are in the repository.

### What is in the repository

- `apps/web` — Next.js application
  - `/` public landing page
  - `/app` protected operations dashboard
  - `/assets/new` add a field and draw its boundary
  - `/auth/*` sign in, sign up, password recovery
- `apps/worker` — scheduled processing worker: selects the next unprocessed satellite scene and runs the pipeline
- `packages/database` — Supabase (PostgreSQL + PostGIS) client and types
- `packages/stac-fetcher` — STAC metadata client for Sentinel-2 scenes
- `packages/anomaly-engine` — explainable NDVI/NDRE scoring
- `supabase` — migrations, seed data, and database tests
- `docs` — architecture and development workflow notes
- `Dockerfile` — production build and standalone runtime

## How it works

1. A user signs in and adds a field boundary (AOI) with a monitoring threshold.
2. The worker selects the next usable Sentinel-2 scene for that field.
3. NDVI and NDRE are calculated and compared with the historical baseline.
4. The score and its evidence are stored, and an alert is raised when the threshold is crossed.
5. The dashboard shows the score, the change, and the reason behind it.

A risk score is shown only when enough valid observations exist. Missing or insufficient data is shown as an explicit state, never as a healthy result.

## Customers

Co-ops, agronomy firms, and ag retailers in the US, UK, and Canada.

## Development

```bash
pnpm install
pnpm typecheck
pnpm test
```

Do not commit `.env` files or service credentials.
