# Kaizen Flow

An **offline-first** personal execution manager for Web and Mobile built with the **Exact** framework (`app.contract`, `app.forma`, TypeScript) and local SQLite storage.

## Features

- **Day Modes & Flexible Daily Instances:** Reusable day templates (*Workday*, *Weekend*, custom modes) preload scheduled blocks and a soft shutdown boundary while keeping each calendar day editable independently.
- **Hybrid Weekly Goals:** Track weekly targets in minutes or sessions without broken-streak penalties, with optional ordered milestones whose next incomplete step surfaces directly inside linked blocks.
- **Blocks + Daily Habits:** Scheduled time blocks for deep work, study, exercise, and rest paired with an unscheduled daily habit checklist.
- **Guided Soft Shutdown & Kaizen Review:** End-of-day prompts to move or release open blocks, explicit overtime confirmation for real deadlines, optional friction tags, and weekly reflection notes.
- **Bilingual UI & Theme Controls:** Instant switching between **English / Español** (`strings/en.json`, `strings/es.json`) and **Light / Dark / System** color schemes (`app.forma` Operational Minimalism palette with bundled offline fonts).

## Architecture

- **SQLite-First Offline Core (`src/db/`, `app:/data/kaizen.db`):** Every read and write targets local SQLite first so scheduling, habit tracking, and guided shutdown work instantaneously without network access.
- **Pure Domain Logic (`src/domain/`):** Day Mode selection, lazy daily instantiation, cross-day block moves, weekly goal/habit rollups, shutdown guards, and Kaizen friction aggregation.
- **Modular Sync Layer (`src/sync/`):** Pluggable sync engine and client interfaces (`RemoteSyncClient`, `SessionTransport`) for connecting Supabase Postgres/Auth/RLS via `.env.local` (see `.env.example`).

## Authorized Access (Supabase Auth)

This app gates all screens behind mandatory login with **no public sign-up UI**. To prevent unauthorized account creation directly against the Supabase Auth API:

1. In the Supabase Dashboard go to **Authentication → Sign In / Providers → Email** and ensure Email/Password sign-in is enabled.
2. Disable **Allow new users to sign up** under **Authentication → Sign In / Providers**.
3. Create or invite authorized users from **Authentication → Users**.

Once signed in, users can continue working offline using their cached session in local SQLite.

## Local Development & Verification

```sh
# Install dependencies
bun install

# Run unit tests (domain, SQLite repo, sync engine, worker)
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

> **Platform note:** Web and Android toolchains are supported on macOS/Linux setups with the Android SDK; building iOS or macOS targets locally requires a full Xcode installation.

## Building & Self-Hosting

Run the production web build to generate a portable static bundle in `dist/`:

```sh
bun run build
```

You can serve `dist/` locally (`bun exact.mjs serve dist`) or deploy it to any static host, CDN, reverse proxy, or container platform that serves SPA fallback routing (`shell.html`).
