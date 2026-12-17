# Kaizen Flow

An **offline-first** personal execution manager for Web and Mobile built with the **Exact** framework (`app.contract`, `app.forma`, TypeScript), backed by **local SQLite**, **Supabase** (Postgres + Auth + strict Row-Level Security) for multi-device sync, and **Cloudflare Workers + Static Assets** (with a 3-day keepalive Cron Trigger).

## Architecture

- **SQLite-First Offline Core (`src/db/`, `app:/data/kaizen.db`):** Every read and write targets local SQLite first so scheduling, habit tracking, and guided shutdown work instantaneously without network access.
- **Pure Domain Logic (`src/domain/`):** Day Mode selection, lazy daily instantiation, cross-day block moves (without mutating base templates), hybrid weekly goal progress (minutes or sessions + optional ordered milestones), soft shutdown/overtime guards, and Kaizen friction aggregation.
- **Operational Minimalism (`app.forma` + `assets/fonts/`):** High-contrast monochrome Bento Grid UI with bundled `Plus Jakarta Sans`, `Inter`, and `JetBrains Mono` fonts and restricted *hanko* red (`#b8281c` / `#ee5345`) reserved exclusively for non-interactive telemetry.
- **Supabase Cloud Sync (`src/supabase/`, `src/sync/`, `supabase/migrations/`):** Uses `@supabase/postgrest-js` and GoTrue `fetch` with `store.exclusive` refresh leasing and idempotent Last-Write-Wins (`push` -> `pull`) sync under strict per-user RLS policies.
- **Cloudflare Workers Hosting (`worker/index.ts`, `cloudflare.config.ts`):** Serves the production `dist/` Exact web bundle with SPA fallback, `/health` endpoint, observability logs/traces, and a `0 9 */3 * *` keepalive Cron Trigger querying `public.app_health`.

## Local Development & Verification

```sh
# Install dependencies
bun install

# Run unit tests (domain, SQLite repo, auth/sync engine, worker)
bun test

# Validate design tokens & WCAG contrast
bun exact.mjs forma check .

# Compile Contract + TypeScript seam check
bun exact.mjs contract build app.contract --json

# Run full Web UI, light/dark, accessibility & Dynamic Type verification
bun exact.mjs verify web

# Start local Web dev server
bun exact.mjs web

# Live-reload on connected Android device/emulator
bun exact.mjs dev --android
```

> **Platform note:** Web and Android toolchains are ready on this machine. Building iOS or macOS targets locally requires a full Xcode installation.

## Supabase Setup

1. Copy `.env.example` to `.env.local` and set your project values (never commit `.env.local`):
   ```sh
   cp .env.example .env.local
   ```
2. Link your Supabase project and push the migration:
   ```sh
   supabase link --project-ref <your-project-ref>
   supabase db push
   supabase db advisors
   ```
3. In the Supabase Dashboard under **Authentication -> Providers -> Email**, confirm Email/Password sign-in is enabled.

## Cloudflare Workers Deployment (`cf` CLI)

1. Build the Exact production web bundle into `dist/`:
   ```sh
   bun run build
   ```
2. Install and authenticate the official `cf` CLI:
   ```sh
   npm install --global cf
   cf auth login
   ```
3. Deploy the Worker, static assets, and 3-day keepalive cron (passing `SUPABASE_URL` and `SUPABASE_KEY` via secrets file so the keepalive cron can query `public.app_health`):
   ```sh
   cf deploy --secrets-file .env.local
   ```
