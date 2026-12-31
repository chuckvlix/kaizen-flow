# Kaizen Flow v4 Rust Hexagonal Monorepo — Feature Logbook
Branch: `feat/rust-monorepo` · Base: `main` / `exact-v3.1` (`b548d58`) · Delivery strategy: `ask-on-risk` (forecast: >400 authored lines across phases) · Engram mirror: pending (project `kaizen-flow` not yet initialized in Engram store)
Test runners: `cargo test --workspace` · `cargo clippy --workspace --all-targets -- -D warnings` · `cargo fmt --all -- --check` · `bun test infra/worker/worker.test.ts`

## Specs

- **S1 — Monorepo Hexagonal con Rust Core:**
  - User: `"reescribir el proyecto con el core en Rust, la interfaz mobile para andorid en kotlin y usar un framework ligero y compatible con Rust para la interfaz web. Para esto necesitaría reescribir toda la app en un monorepo con directorios propios y bien definidos."`
  - User: `"Vamos con la arquitectura Hexagonal con Rust Core."`
- **S2 — Sincronización automática confiable (offline-first):**
  - User: `"El principal problema que tengo con Exact es que no sincroniza los cambios que hago en web con la app mobile, ni siquiera cuando le doy al botón de Sincronizar."`
  - User: `"arquitectura sólida que pueda trasladar a proyectos más grandes que requieran sincronización automática y vayan creciendo o escalando con el tiempo"`
  - Assumption: `SyncCoordinator` (outbox + debounce + foreground/reconnect + Android `WorkManager` + single-flight) remains compatible with existing Supabase v5 migrations.
- **S3 — Interfaz Android nativa (Kotlin + Jetpack Compose):**
  - Kotlin + Jetpack Compose app in `apps/android` consuming `crates/kaizen-ffi` via UniFFI.
- **S4 — Interfaz Web ligera (Preact):**
  - User: `"Vamos con Preact"`
  - Preact + Vite + TypeScript app in `apps/web` consuming `crates/kaizen-wasm` (WASM) and deployed via the existing Cloudflare Worker.
- **S5 — Mismo repositorio con respaldo seguro:**
  - Annotated archive tag `exact-v3.1` on `main` (`b548d58`); work on `feat/rust-monorepo`.
  - Keep `supabase/` at repository root (preserving `supabase/migrations/` and untracked `supabase/.temp/`).
  - Move `worker/` -> `infra/worker/`, `assets/` -> `shared/assets/`, `strings/` -> `shared/strings/`.
  - Preserve untracked local files (`.env.local`, `DEPLOYMENT.local.md`, `supabase/.temp/`).
- **S6 — Base compilable y frontera Hexagonal (Fase 0):**
  - User: `"Estupendo. Arranquemos con la Fase 0"`
  - Cargo workspace with 6 crates enforcing Hexagonal dependency boundaries at compile time:
    - `kaizen-domain`: zero dependencies.
    - `kaizen-app`: depends only on `kaizen-domain`.
    - `kaizen-wasm`: must not depend on `kaizen-adapter-sqlite`.
  - Checks: `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all -- --check`, `bun test infra/worker/worker.test.ts`.

## Tasks

- [ ] **T0** — `S1, S5, S6`: Phase 0 — tag `exact-v3.1`, branch `feat/rust-monorepo`, reorganize `infra/worker` and `shared/`, remove Exact scaffolding, scaffold 6-crate Hexagonal Cargo workspace, update docs/`AGENTS.md` · Route: inline · Risk: item 5 (deploy/env config & workspace scaffold)
- [ ] **T1** — `S1, S2`: Phase 1 — port `kaizen-domain` and `kaizen-app` (ports, use cases, automatic `SyncCoordinator`) with in-memory unit tests · Route: pending authorization
- [ ] **T2** — `S2`: Phase 2 — implement `kaizen-adapter-sqlite` (v5 schema) and `kaizen-adapter-supabase` (PostgREST/GoTrue) + audit prior sync flow · Route: pending authorization
- [ ] **T3** — `S4`: Phase 3 — implement `kaizen-wasm` + browser persistence and `apps/web` (Preact + Vite + TS) integrated with Cloudflare Worker · Route: pending authorization
- [ ] **T4** — `S3, S2`: Phase 4 — implement `kaizen-ffi` (UniFFI) and `apps/android` (Kotlin + Jetpack Compose + `WorkManager` auto-sync) · Route: pending authorization
- [ ] **T5** — `S1–S6`: Phase 5 — full E2E verification (Web <-> Android sync), parity audit, and merge preparation · Route: pending authorization

## Log

- **L1 (2026-12-30, verbatim):**
  "Creo que Exact no está dando los resultados que quería. Prefiero cambiar el enfoque y reescribir el proyecto con el core en Rust, la interfaz mobile para andorid en kotlin y usar un framework ligero y compatible con Rust para la interfaz web. Para esto necesitaría reescribir toda la app en un monorepo con directorios propios y bien definidos.
  ¿Podemos hacer esto? ¿Cuáles serían las principales dificultades? ¿Qué ventajas traería hacerlo? ¿Debemos crear otro repositorio o podemos trabajar en el actual?"
- **L2 (2026-12-31, verbatim):**
  "La UI va genial y responde rápido, tanto en web como en Android. El principal problema que tengo con Exact es que no sincroniza los cambios que hago en web con la app mobile, ni siquiera cuando le doy al botón de Sincronizar. Sospecho que me puede seguir generando este tipo de problemas porque es un framework experimental que todavía no es una beta estable. Lo usé para experimentar, pero quiero usar esta app en mi día a día, y para ello necesito que mi stack sea maduro, sólido y escalable. Por eso pensaba que la mejor opción será tener un core sólido en Rust y distribuir la UI para las plataformas que utilizo actualmente, web y android."
  "Vamos con la arquitectura Hexagonal con Rust Core. Creo que es buena oportunidad para aprender una arquitectura sólida que pueda trasladar a proyectos más grandes que requieran sincronización automática y vayan creciendo o escalando con el tiempo"
- **L3 (2026-12-31, verbatim):** "Vamos con Preact"
- **L4 (2026-12-31, verbatim):** "Estupendo. Arranquemos con la Fase 0"
- **L5 (Design decision):** Kept `supabase/` at repository root rather than moving it under `infra/supabase/` so `supabase db push` and `supabase db advisors` continue working from the root and untracked `supabase/.temp/` link state stays intact.
