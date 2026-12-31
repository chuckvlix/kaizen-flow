# Kaizen Flow

An **offline-first** personal execution manager for Web and Android, transitioning to a **Hexagonal Architecture monorepo** with a shared **Rust core**, a **Kotlin / Jetpack Compose** Android client, and a **Preact + Vite + TypeScript** web client.

> **Previous version archive:** The Exact v3.1 implementation is preserved on the `exact-v3.1` git tag (`main` branch).

## Monorepo Layout

- `crates/kaizen-domain` — Pure domain rules (zero dependencies, zero I/O).
- `crates/kaizen-app` — Hexagonal ports, use cases, and automatic `SyncCoordinator`.
- `crates/kaizen-adapter-sqlite` — Native SQLite v5 persistence adapter (Phase 2).
- `crates/kaizen-adapter-supabase` — Supabase PostgREST / GoTrue adapter (Phase 2).
- `crates/kaizen-ffi` — Android UniFFI composition root (Phase 4).
- `crates/kaizen-wasm` — Web WASM composition root (Phase 3; excludes native SQLite adapter).
- `apps/web` — Preact + Vite + TypeScript web frontend (Phase 3).
- `apps/android` — Kotlin + Jetpack Compose + `WorkManager` Android client (Phase 4).
- `infra/worker` — Cloudflare Worker serving `/health`, static assets, and the Supabase keepalive cron.
- `shared/` — Shared icons, bundled fonts (`shared/assets`), and bilingual strings (`shared/strings`).
- `supabase/` — Supabase SQL migrations kept at repository root for CLI compatibility.
- `docs/architecture.md` — Architecture Decision Record (ADR-001).

## Verification

```sh
# Rust workspace tests, lints, and formatting
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check

# Cloudflare Worker unit tests
bun test infra/worker/worker.test.ts
```

Or via `package.json` scripts:

```sh
bun run check:rust
bun run test:worker
```

## Status

- **Phase 0 (current):** Archive tag `exact-v3.1`, branch `feat/rust-monorepo`, directory reorganization, and 6-crate Hexagonal Cargo workspace scaffold.
- **Phase 1 (next):** Port `kaizen-domain` and `kaizen-app` (ports, use cases, automatic `SyncCoordinator`).
- **Phase 2:** Implement `kaizen-adapter-sqlite` and `kaizen-adapter-supabase`.
- **Phase 3:** Build `kaizen-wasm` and `apps/web` (Preact + Vite + TypeScript).
- **Phase 4:** Build `kaizen-ffi` (UniFFI) and `apps/android` (Kotlin + Jetpack Compose + `WorkManager`).
- **Phase 5:** End-to-end Web ↔ Android sync verification and merge to `main`.
