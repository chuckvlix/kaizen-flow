# Kaizen Flow

An **offline-first** personal execution manager for Web and Android built as a **Hexagonal Architecture monorepo** with a shared **Rust core**, a **Kotlin / Jetpack Compose** Android client, and a **Preact + Vite + TypeScript** web client backed by Supabase and Cloudflare Workers.

> **Previous version archive:** The Exact v3.1 implementation is preserved on the `exact-v3.1` git tag (`main` at `b548d58`).

## Monorepo Layout

- `crates/kaizen-domain` — Pure domain rules (zero dependencies, zero I/O).
- `crates/kaizen-app` — Hexagonal ports, use cases, and automatic `SyncCoordinator` / `SyncRunner`.
- `crates/kaizen-adapter-sqlite` — Native SQLite v5 persistence adapter with WAL and incremental migrations.
- `crates/kaizen-adapter-supabase` — Transport-agnostic PostgREST / GoTrue adapter with optional `native-http` (`ureq`).
- `crates/kaizen-ffi` — Android UniFFI 0.33 composition root exposing `KaizenCore` and `NativeAppController`.
- `crates/kaizen-wasm` — Web WASM composition root exposing `KaizenWebClient`, `WebAppController`, and atomic `IndexedDbStorage` (excludes `kaizen-adapter-sqlite`, `ureq`, and `uniffi`).
- `apps/web` — Preact + Vite + TypeScript web frontend consuming `crates/kaizen-wasm/pkg/`.
- `apps/android` — Kotlin + Jetpack Compose + Material 3 + `WorkManager` + Android Keystore client consuming `crates/kaizen-ffi`.
- `infra/worker` — Cloudflare Worker serving `/health`, static assets (`ASSETS`), and the Supabase keepalive cron.
- `shared/` — Shared icons, bundled fonts (`shared/assets`), and bilingual strings (`shared/strings/en.json`, `es.json`).
- `supabase/` — Supabase SQL migrations kept at repository root for CLI compatibility.
- `scripts/build-android-ffi.sh` — Cross-compiles `libkaizen_ffi.so` (`arm64-v8a`, `x86_64`) and generates UniFFI Kotlin bindings.
- `docs/architecture.md` — Architecture Decision Record (ADR-001).

## Verification & Builds

```sh
# Rust core, adapters, FFI, WASM, and bidirectional Web <-> Android E2E sync
cargo test --workspace
cargo test -p kaizen-adapter-supabase --features native-http
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p kaizen-wasm --target wasm32-unknown-unknown -- -D warnings
cargo fmt --all -- --check

# Web (WASM + Preact + Vite + Worker)
bun run --cwd apps/web typecheck
bun run build:web
bunx vite build
bun test apps/web/src/ infra/worker/worker.test.ts

# Android (NDK + UniFFI + Gradle + Compose + JVM unit tests)
bash scripts/build-android-ffi.sh
cd apps/android && ./gradlew testDebugUnitTest assembleDebug
```

> **Live Supabase note:** Before running live sync against a Supabase project, confirm `supabase db push` has applied `supabase/migrations/20261227150556_v5_goal_sort_order.sql` (otherwise PostgREST surfaces an explicit `PGRST204` error). Keep only the public anon/publishable key in `SUPABASE_KEY` (never `service_role`).

## Status

All implementation phases (**Phases 0–5**) are complete on branch `feat/rust-monorepo`:

- **Phase 0:** Archive tag `exact-v3.1`, branch `feat/rust-monorepo`, directory layout, and 6-crate Hexagonal Cargo workspace.
- **Phase 1:** Pure `kaizen-domain` and `kaizen-app` (ports, use cases, automatic `SyncCoordinator`).
- **Phase 2:** `kaizen-adapter-sqlite` (v5 schema & migrations) and `kaizen-adapter-supabase` (PostgREST/GoTrue).
- **Phase 3:** `kaizen-wasm` (atomic `IndexedDbStorage`) and `apps/web` (Preact + Vite + TypeScript).
- **Phase 4:** `kaizen-ffi` (UniFFI 0.33 + NDK) and `apps/android` (Kotlin + Jetpack Compose + `WorkManager` + Keystore).
- **Phase 5:** Reliability hardening (RAII refresh guard, HTTP 429 retry, IDB abort on staging failure, Android concurrency), bidirectional Web ↔ Android E2E sync verification, docs polish, and merge-readiness audit.
