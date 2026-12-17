# Kaizen Flow — Feature Logbook
Branch: `feat/kaizen-flow-mvp`
Stack: Exact (Contract + TypeScript + `app.forma`) · Local SQLite (`app:/data/kaizen.db`) · Supabase (Postgres + Auth + RLS) · Cloudflare Workers + Static Assets

## Specs

- **S1 — Day Modes & Flexible Daily Instances:** Reusable Day Modes (`Workday`, `Weekend`, `Light Day`, etc.) define time blocks and a shutdown minute, assigned by default to weekdays but switchable per date. Each calendar day materializes its own editable instance so rescheduling, moving a block to another day, or skipping never mutates the base mode.
- **S2 — Hybrid Goals (Weekly Targets + Optional Milestones):** Every goal tracks a measurable weekly target (`minutes` or `sessions`) without punitive broken-streak UI, plus an optional ordered milestone list. Linked blocks surface the next incomplete milestone automatically; time-only goals track weekly effort without requiring subtasks.
- **S3 — Separated Blocks & Daily Habits:** Scheduled time blocks cover deep work, study, exercise, and rest; lightweight unscheduled habits live in a separate daily checklist with realistic weekly target days.
- **S4 — Manual Block Execution:** Blocks are marked manually as `planned`, `done` (full duration), `partial` (with logged actual minutes), `moved` (to another date), or `skipped` — no mandatory live timer.
- **S5 — Guided Soft Shutdown & Overtime Override:** Past `shutdown_minute`, the app offers a guided soft shutdown to move remaining planned blocks to tomorrow or release them. Adding or logging productive work after shutdown shows an `alertdialog` rest warning while still allowing explicit `is_overtime` blocks for real deadlines.
- **S6 — Kaizen Friction & Weekly Review:** Optional 1-tap friction tags (`unexpected_errand`, `low_energy`, `block_too_long`, `urgent_deadline`, `interruption`, `overestimated`) on partial, moved, skipped, or overtime blocks feed a Weekly Kaizen Review showing goal adherence, habit consistency, overtime load, and friction breakdown to adjust modes or targets.
- **S7 — Operational Minimalism (`app.forma` + Offline Typography):** High-contrast monochrome Bento Grid UI in English with bundled `Plus Jakarta Sans`, `Inter`, and `JetBrains Mono` fonts. Surgical *hanko* red (`#D13426` / `#EE5345`) is strictly non-interactive telemetry (Now line, Shutdown/Overtime boundary, Kaizen friction dot).
- **S8 — Offline-First Cloud Sync & Hosting:** Local SQLite (`app:/data/kaizen.db`) is always the source of truth; Supabase (Postgres + Auth + RLS via `@supabase/postgrest-js` and GoTrue `fetch`) handles LWW sync; Cloudflare Workers + Static Assets serves the web app and runs a 3-day keepalive Cron Trigger.

## Tasks

- [x] **T1 (Phase 1)** — `S1–S8`: Foundation, `app.forma`, bundled fonts, pure domain core (`src/domain/`), local SQLite layer (`src/db/`), unit tests (`tests/domain.test.ts`, `tests/db.test.ts`) · Route: inline · Commit: `7a4042b`
- [x] **T2 (Phase 2)** — `S1, S3, S4, S5, S7`: Today Bento View, block lifecycle actions, daily habits, guided soft shutdown & overtime override (`src/features/today/`, `app.contract`, `app.ts`) · Route: inline · Commit: `2c9fb0e`
- [x] **T3 (Phase 3)** — `S1, S2, S6, S7`: Goals & milestones (`src/features/goals/`), Day Modes & habits editor (`src/features/modes/`), Weekly Kaizen Review (`src/features/kaizen/`) · Route: inline · Commit: `0a1d9ab`
- [x] **T4 (Phase 4)** — `S8`: Supabase schema + RLS migration, Exact GoTrue auth (`src/supabase/auth.ts`), offline-first LWW sync engine (`src/sync/engine.ts`), Account UI (`src/features/account/`), sync tests (`tests/sync.test.ts`) · Route: inline · Commit: `977091e`
- [x] **T5 (Phase 5)** — `S7, S8`: Cloudflare Workers + Static Assets + 3-day keepalive cron (`cloudflare.config.ts`, `worker/index.ts`), full Contract UI tests (`app.test.contract`), end-to-end verification · Route: inline · Commit: recorded after commit

## Log

- **L1 (Original Request & Business Rules):** Offline-first personal execution manager for Web & Mobile built with Exact. Preloads structured days from Day Modes with flexible daily instances; focuses on weekly goal attainment without frustration; supports hybrid goals (weekly time/sessions + optional ordered milestones); separates scheduled blocks from lightweight daily habits; manual block status (`planned`, `done`, `partial`, `moved`, `skipped`); guided soft shutdown with explicit overtime override; optional Kaizen friction tags feeding weekly reviews; English UI; Operational Minimalism monochrome visual identity with restricted *hanko* red telemetry; cloud sync via Supabase (Postgres + Auth + RLS) and hosting on Cloudflare Workers + Static Assets with periodic keepalive query.
