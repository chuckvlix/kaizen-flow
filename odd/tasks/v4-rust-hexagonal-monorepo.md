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

- [x] **T0** — `S1, S5, S6`: Phase 0 — tag `exact-v3.1`, branch `feat/rust-monorepo`, reorganize `infra/worker` and `shared/`, remove Exact scaffolding, scaffold 6-crate Hexagonal Cargo workspace, update docs/`AGENTS.md` · Route: inline · Risk: item 5 (deploy/env config & workspace scaffold) · Commit: `526c180`
- [x] **T1** — `S1, S2`: Phase 1 — port `kaizen-domain` and `kaizen-app` (ports, use cases, automatic `SyncCoordinator`) with in-memory unit tests · Route: inline · Risk: item 2 & item 4 (auth/sync state machine & single-flight concurrency) · Commits: `5108eac`, `910404e`, `0131dcb`
- [x] **T2** — `S2`: Phase 2 — implement `kaizen-adapter-sqlite` (v5 schema) and `kaizen-adapter-supabase` (PostgREST/GoTrue) + audit prior sync flow · Route: inline · Risk: item 1, item 2 & item 5 (SQLite v5 schema/migrations, auth/session refresh, new crate deps `rusqlite`/`serde`/`serde_json`/`ureq`) · Commits: `139b227`, `0da97ee`, `5e6ac91`
- [x] **T3** — `S4`: Phase 3 — implement `kaizen-wasm` + browser persistence and `apps/web` (Preact + Vite + TS) integrated with Cloudflare Worker · Route: inline · Risk: item 2 & item 5 (browser auth/session persistence in IndexedDB/localStorage and new WASM/Preact/Vite build & Cloudflare asset pipeline) · Commits: `5685ede`, `4703e83`
- [x] **T4** — `S3, S2`: Phase 4 — implement `kaizen-ffi` (UniFFI) and `apps/android` (Kotlin + Jetpack Compose + `WorkManager` auto-sync) · Route: inline · Risk: item 2 & item 5 (Android Keystore session persistence, UniFFI/JNA boundary, NDK cross-compilation, and Gradle/WorkManager integration) · Commits: `b896a8f`, `10e831c`, `fef502b`
- [x] **T5** — `S1–S6`: Phase 5 — full E2E verification (Web <-> Android sync), parity audit, and merge preparation · Route: inline · Risk: item 2, item 4 & item 5 (auth refresh guard, HTTP 429 retry, IndexedDB abort, cross-client E2E sync & release readiness) · Commits: `0cf95d1`, `324fc3d`, `9b0966c`, `c710c06`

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
- **L6 (Phase 0 verification & independent audit on `526c180`):**
  - `cargo test --workspace`: 6 passed, 0 failed (0 warnings after adding `const` schema match assertion in `crates/kaizen-ffi/src/lib.rs` to satisfy Rust 1.100 `cargo::unused_dependencies`).
  - `cargo clippy --workspace --all-targets -- -D warnings`: exit 0, 0 warnings.
  - `cargo fmt --all -- --check`: exit 0.
  - `bun test infra/worker/worker.test.ts`: 3 pass, 0 fail (19 `expect()` calls).
  - `cargo metadata --no-deps --format-version 1`: 6 crates confirmed; `kaizen-domain` has `[]`, `kaizen-app` has `["kaizen-domain"]`, `kaizen-wasm` excludes `kaizen-adapter-sqlite`.
  - Git & preserved files: annotated tag `exact-v3.1` == `main` (`b548d58e6fed9d7bafd309f2d58d3a40976ec119`), `CLAUDE.md` symlink intact, `supabase/migrations/` (7 files), `supabase/.temp/`, `.env.local`, and `DEPLOYMENT.local.md` preserved.
  - Independent read-only verifier (`87cf1ea4-bd6e-4d9f-b3ce-521d035308bb`, `exact-v3.1..526c180`): `S1: PASS`, `S5: PASS`, `S6: PASS`, 0 blockers (`S2`/`S3`/`S4` deferred to Phases 1–4). Non-blocking notes: `bun.lock` still references `@supabase/postgrest-js@2.120.1` (to refresh in Phase 3 / next `bun install`), and gitignored Exact artifacts (`.exact/`, `app.contract.d.ts`, `dist/`, `dist.gen/`, `dist.gen.reaped`, `dist.lock`) remain untouched on disk.
- **L7 (Phase 1 verification & independent audit on `b7ff779..0131dcb`):**
  - Work units: `5108eac` (`kaizen-domain`), `910404e` (`kaizen-app` ports/sync engine/`SyncCoordinator`/in-memory adapters), `0131dcb` (`kaizen-app` use cases + multi-device integration tests).
  - `cargo test --workspace`: 34 passed, 0 failed (`kaizen-domain`: 16, `kaizen-app`: 1 unit + 10 sync/coordinator + 3 multi-device, adapters/ffi/wasm: 4).
  - `cargo clippy --workspace --all-targets -- -D warnings`: exit 0, 0 warnings.
  - `cargo fmt --all -- --check`: exit 0.
  - `bun test infra/worker/worker.test.ts`: 3 pass, 0 fail (19 `expect()` calls).
  - `cargo metadata --no-deps --format-version 1`: 6 crates confirmed; `kaizen-domain: []`, `kaizen-app: ["kaizen-domain"]`, `kaizen-wasm` excludes `kaizen-adapter-sqlite`; zero external deps in `Cargo.lock`.
  - Independent read-only verifier (`912586a3-fa29-475e-a1c8-4b70696af42f`, `b7ff779..0131dcb`): `S1: PASS`, `S2: PASS`, `S6: PASS`, 0 blockers (`S3`/`S4` deferred to Phases 3–4). Non-blocking notes for Phase 2/polish: (1) emit remote tombstone on dedup if `dup_id` was previously synced, (2) enforce `sync_seq ASC` ordering in `kaizen-adapter-supabase`, (3) propagate winning `dup` casing to goals already pointing to canonical `area_id`, (4) wrap post-seed sync error in `SignInOutcome` instead of returning `Err`, (5) optionally check target overlap before persisting lazy `target_schedule` in `move_block_to_date`, (6) note delimiter assumption in `encode_seed_row_ids` (safe for UUIDs), (7) add `total_productive_minutes` convenience field to `MultiWeekKaizenTrend` if UI needs it.
- **L8 (Phase 2 verification & independent audit on `a876595..5e6ac91`):**
  - Work units: `139b227` (Phase 1 audit refinements: synced duplicate remote tombstones + canonical goal casing refresh + post-seed error inside `SignInOutcome`), `0da97ee` (`kaizen-adapter-sqlite` v5 schema/migrations/`StoragePort`), `5e6ac91` (`kaizen-adapter-supabase` config/transport/codec/auth/PostgREST + optional `native-http` `ureq` + `kaizen-ffi` full-stack test).
  - `cargo test --workspace`: 46 passed, 0 failed (`kaizen-adapter-sqlite`: 1+5, `kaizen-adapter-supabase`: 1+0+4, `kaizen-app`: 1+3+12, `kaizen-domain`: 16, `kaizen-ffi`: 1+1, `kaizen-wasm`: 1).
  - `cargo test -p kaizen-adapter-supabase --features native-http`: 6 passed, 0 failed (includes `native_http_loopback`; 47 unique Rust tests total).
  - `cargo clippy --workspace --all-targets -- -D warnings` & `cargo clippy -p kaizen-adapter-supabase --features native-http --all-targets -- -D warnings`: exit 0, 0 warnings.
  - `cargo fmt --all -- --check`: exit 0.
  - `bun test infra/worker/worker.test.ts`: 3 pass, 0 fail (19 `expect()` calls).
  - `cargo metadata --no-deps --format-version 1`: `kaizen-domain: []`, `kaizen-app: ["kaizen-domain"]`, `kaizen-adapter-supabase` default features `[]` (`ureq` strictly optional under `native-http`), `kaizen-wasm` excludes both `kaizen-adapter-sqlite` and `native-http`.
  - Independent read-only verifier (`4c753a82-1cfa-4010-ab7b-5f988b12f8af`, `a876595..5e6ac91`): `S1: PASS`, `S2: PASS`, `S6: PASS`, 0 blockers (`S3`/`S4` deferred to Phases 3–4). Non-blocking notes: (1) wrap `refresh_in_flight` reset in an RAII drop guard for cancellation safety, (2) dispatch blocking `UreqHttpTransport` via `spawn_blocking` if called on async executors in Phase 4, (3) optional legacy v1/v2 SQLite column data backfills and `idx_goals_area`, (4) refresh canonical `mode_blocks` on `BlockTemplate` dedup, (5) strict `weekdays` element parsing, `<= prev` duplicate `sync_seq` check, HTTP `429` retryable mapping, and project-scoped `sign_out` clear.
  - Reminder before live sync: verify `supabase db push` has applied `supabase/migrations/20261227150556_v5_goal_sort_order.sql` on the target Supabase project (if missing, PostgREST will now return an explicit `PGRST204` diagnostic instead of failing silently). Note `rusqlite 0.41.1` requires Rust `>= 1.89.0` (current toolchain: `1.100.1`).
- **L9 (Phase 3 verification & independent audit on `b408f4e..4703e83`):**
  - Work units: `5685ede` (`kaizen-wasm` DTOs, `WebAppController`, atomic `IndexedDbStorage` over `records` + `sync_meta`, `FetchHttpTransport` / `LocalStorageSessionStore` / browser port adapters, `KaizenWebClient` `wasm-bindgen` facade, controller integration test), `4703e83` (`apps/web` Preact + Vite + TypeScript app consuming `crates/kaizen-wasm/pkg/`, 7 screens/components, `KaizenClient` auto-sync scheduler, shared bilingual strings, tokens/CSS, `i18n.test.ts`, `theme.test.ts`, root `package.json` scripts updated to `bun run --cwd apps/web ...`, `ModesScreen.tsx` `runAction` return type widened to `Promise<unknown>`, `apps/web/tsconfig.json` excluding `**/*.test.ts`).
  - `cargo test --workspace`: 47 passed, 0 failed (`kaizen-adapter-sqlite`: 1+5, `kaizen-adapter-supabase`: 1+0+4, `kaizen-app`: 1+3+12, `kaizen-domain`: 16, `kaizen-ffi`: 1+1, `kaizen-wasm`: 1+1).
  - `cargo test -p kaizen-adapter-supabase --features native-http`: 6 passed, 0 failed (includes `native_http_loopback`; 48 unique Rust tests total).
  - `cargo clippy --workspace --all-targets -- -D warnings` & `cargo clippy -p kaizen-wasm --target wasm32-unknown-unknown -- -D warnings`: exit 0, 0 warnings.
  - `cargo fmt --all -- --check`: exit 0.
  - `bun run --cwd apps/web typecheck`: exit 0, 0 errors.
  - `bun run build:web`: exit 0 (`kaizen_wasm` release build + `apps/web/dist/`: `index.html` 1.02 kB, `index-*.css` 14.38 kB / 3.57 kB gzip, `index-*.js` 132.27 kB / 34.36 kB gzip, `kaizen_wasm_bg-*.wasm` 2,385.21 kB / 482.90 kB gzip, `manifest.json`, `assets/fonts/`, `assets/icons/`; `shared/strings` not copied raw).
  - `bunx vite build`: exit 0; `.cloudflare/output/v1/workers/default/bundle/index.js` (2.19 kB) and `.cloudflare/output/v1/workers/default/assets/` verified with all built web assets.
  - `bun test apps/web/src/ infra/worker/worker.test.ts`: 8 pass, 0 fail (33 `expect()` calls).
  - `cargo metadata --no-deps --format-version 1`: `kaizen-domain: []`, `kaizen-app: ["kaizen-domain"]`, `kaizen-wasm` excludes `kaizen-adapter-sqlite` and `native-http`/`ureq`; zero `unsafe` in `crates/`.
  - Independent read-only verifier (`701d0b82-0fd6-49e2-8c85-47ac933394a6`, `b408f4e..4703e83`): `S1: PASS`, `S2: PASS`, `S4: PASS`, `S6: PASS`, 0 blockers (`S3` deferred to Phase 4, `S5` verified in Phase 0). Non-blocking notes for polish: (1) call `tx.abort()` when `IndexedDbStorage::apply_batch` returns `Err` mid-loop, (2) serialize concurrent `apply_batch` calls with a single-writer async queue, (3) drop uncalled `Closure::forget()` handles on IDB callbacks, (4) consider `<h2>` for dialog titles inside `ModalDialog.tsx`, (5) add `if (this.disposed || !this.signedIn) return;` guard inside `KaizenClient` `setTimeout` callback, (6) ensure `.env.local` keeps only the public anon/publishable `SUPABASE_KEY` (never `service_role`) since `envPrefix: ['VITE_', 'SUPABASE_']` bundles it client-side, (7) align `vite` major version between `apps/web/package.json` (`^6.0.0`) and root `package.json` (`^8.4.4`).
- **L10 (Phase 4 verification & independent audit on `261cf68..fef502b`):**
  - Work units: `b896a8f` (`kaizen-ffi` UniFFI 0.33.0 bindings, typed DTOs, `NativeAppController`, `KaizenCore` facade, `AndroidSessionStore`/`AndroidSyncEventListener` foreign callbacks, `tests/controller.rs`, `scripts/build-android-ffi.sh`), `10e831c` (`FfiError` field renamed from `message` to `detail` to avoid Kotlin `Throwable.message` collision), `fef502b` (`apps/android` Gradle 9.8.0 + AGP 9.4.1 + Kotlin 2.4.10 + Compose BOM `2026.09.00` + `WorkManager` + `KeystoreSessionStore` AES-256-GCM + `CopySharedFontsTask` + shared `strings/` + 6 screens + 3 JVM unit tests + `proguard-rules.pro` + updated `package.json` and `AGENTS.md`).
  - Native libraries & APK: `scripts/build-android-ffi.sh` built `arm64-v8a/libkaizen_ffi.so` (8.9M) and `x86_64/libkaizen_ffi.so` (9.6M) with NDK `27.1.12297006` + generated `kaizen_ffi.kt` (234K). `cd apps/android && ./gradlew testDebugUnitTest assembleDebug --no-daemon` passed (`compileSdk 37.2`, `minSdk 26`, `targetSdk 36`): 7 JUnit tests passed, 0 failed (`FormattersTest`: 4, `SharedStringsTest`: 1, `SyncDirectiveMappingTest`: 2); `app-debug.apk` (39M) verified containing both `libkaizen_ffi.so` ABIs, `libjnidispatch.so`, `assets/en.json`, `assets/es.json`, and all 3 bundled fonts (`inter.ttf`, `jetbrains_mono.ttf`, `plus_jakarta_sans.ttf`).
  - Cross-workspace checks: `cargo test --workspace`: 49 passed, 0 failed (`kaizen-adapter-sqlite`: 6, `kaizen-adapter-supabase`: 6 with unified `native-http`, `kaizen-app`: 16, `kaizen-domain`: 16, `kaizen-ffi`: 3, `kaizen-wasm`: 2); `cargo test -p kaizen-adapter-supabase --features native-http`: 6 passed, 0 failed; `cargo clippy` (native & `wasm32-unknown-unknown`): exit 0, 0 warnings; `cargo fmt --all -- --check`: exit 0; `bun run --cwd apps/web typecheck`: exit 0; `bun test apps/web/src/ infra/worker/worker.test.ts`: 8 pass, 0 fail (33 `expect()` calls).
  - Hexagonal & WASM isolation (`cargo metadata --no-deps --format-version 1` + `cargo tree -p kaizen-wasm -e normal`): `kaizen-domain: []`, `kaizen-app: ["kaizen-domain"]`, `kaizen-wasm` excludes `kaizen-adapter-sqlite`, `native-http`/`ureq`, and `uniffi`; root `unsafe_code = "forbid"` intact for 5 crates, `kaizen-ffi` uses `unsafe_code = "deny"` with zero hand-written `unsafe`.
  - Independent read-only verifier (`fa8977ec-f077-42ce-a9c9-5d85960b72f4`, `261cf68..fef502b`): `S1: PASS`, `S2: PASS`, `S3: PASS`, `S6: PASS`, 0 blockers (`S4` verified in Phase 3, `S5` verified in Phase 0). Non-blocking notes for polish: (1) align `KaizenCore::new` doc comment vs `SupabaseConfig::new` error variant (`AppError::Sync` -> `FfiError::Internal` vs `Validation`), (2) mark `KaizenRepository.timerJob` `@Volatile` or guard with a mutex, (3) mark `holder` in `KaizenRuntime.getOrNull` `@Volatile` or use `AtomicReference`, (4) consider `Result.retry()` for transient pull-only errors in `KaizenSyncWorker` when `pending == 0u`, (5) rename or expand `SyncDirectiveMappingTest` to also cover `SyncDirectiveFfi` handling. Also note minor Compose deprecation warning on `Icons.Rounded.TrendingUp` -> `Icons.AutoMirrored.Rounded.TrendingUp` in `KaizenApp.kt:99`.
- **L11 (Phase 5 E2E verification, hardening & final merge-readiness audit on `exact-v3.1..c710c06`):**
  - Work units: `0cf95d1` (`RefreshGuard` RAII drop guard in `auth.rs`, HTTP `429` & `>= 500` mapped to `AppError::Network` in `postgrest.rs`, `tx.abort()` on staging errors in `IndexedDbStorage::apply_batch`, `disposed || !signedIn` timer guard in `client.ts`, `FfiError::Validation` mapping in `KaizenCore::new`, `timerLock` in `KaizenRepository.kt`, `AtomicReference` in `KaizenRuntime.kt`, `WorkerSyncPolicy` + unit tests, `Icons.AutoMirrored.Rounded.TrendingUp` in `KaizenApp.kt`), `324fc3d` (`crates/kaizen-ffi/tests/web_android_e2e_sync.rs` verifying bidirectional `WebAppController` <-> `NativeAppController` + `SqliteStorage` v5 sync, HTTP 503/429 retryable backoff, tombstones/archives, and sign-out isolation), `9b0966c` (`README.md` and `docs/architecture.md` updated to completed v4 monorepo), `c710c06` (`Cargo.lock` updated with `kaizen-wasm` dev-dep under `kaizen-ffi`).
  - Full cross-platform matrix:
    - `bash scripts/build-android-ffi.sh`: exit 0 (`arm64-v8a` & `x86_64` `.so` + `kaizen_ffi.kt`).
    - `cargo test --workspace`: 50 passed, 0 failed (`kaizen-adapter-sqlite`: 6, `kaizen-adapter-supabase`: 6, `kaizen-app`: 16, `kaizen-domain`: 16, `kaizen-ffi`: 4 including `web_android_e2e_sync`, `kaizen-wasm`: 2).
    - `cargo test -p kaizen-adapter-supabase --features native-http`: 6 passed, 0 failed.
    - `cargo clippy --workspace --all-targets -- -D warnings` & `cargo clippy -p kaizen-wasm --target wasm32-unknown-unknown -- -D warnings`: exit 0, 0 warnings.
    - `cargo fmt --all -- --check`: exit 0.
    - `bun run --cwd apps/web typecheck`: exit 0.
    - `bun run build:web`: exit 0 (`index.html` 1.02 kB, CSS 14.38 kB / 3.57 kB gzip, JS 132.39 kB / 34.39 kB gzip, `kaizen_wasm_bg-*.wasm` 2,392.97 kB / 484.98 kB gzip).
    - `bunx vite build`: exit 0 (Worker bundle 2.19 kB / 1.05 kB gzip).
    - `bun test apps/web/src/ infra/worker/worker.test.ts`: 8 pass, 0 fail (33 `expect()` calls).
    - `cd apps/android && ./gradlew testDebugUnitTest assembleDebug --no-daemon`: exit 0, 0 Kotlin compiler warnings; 8 JUnit tests passed, 0 failed (`FormattersTest`: 4, `SharedStringsTest`: 1, `SyncDirectiveMappingTest`: 3).
    - `cargo metadata --no-deps --format-version 1` & `cargo tree -p kaizen-wasm -e normal --depth 1`: `kaizen-domain: []`, `kaizen-app: ["kaizen-domain"]`, `kaizen-wasm` excludes `kaizen-adapter-sqlite`, `ureq`, and `uniffi`.
  - Final independent read-only verifier (`dbcc3be3-a484-428a-8505-721dc4594b83`, `exact-v3.1..c710c06`): `S1`–`S6` all **PASS**, Web vs Android feature parity confirmed, zero AI attribution, zero leaked secrets or tracked build artifacts, `main` == `exact-v3.1` (`b548d58`) untouched, preserved local files intact. Initial hygiene blocker (`M Cargo.lock`) resolved at `c710c06` and rechecked -> **`READY TO MERGE`**.
  - Minor non-blocking polish items noted for post-merge follow-up: extract a few remaining hardcoded English labels in Android screens into `shared/strings/` and align `KaizenScreen` trend legend keys with Web.
  - Pre-live reminder: confirm `supabase db push` has applied `supabase/migrations/20261227150556_v5_goal_sort_order.sql` on the target Supabase project before live sync.
