# Kaizen Flow — Agent Instructions

Kaizen Flow v4 is a **Hexagonal Architecture monorepo** with a shared **Rust core**, a **Kotlin / Jetpack Compose** Android app, and a **Preact + Vite + TypeScript** web app backed by Supabase and a Cloudflare Worker.

The previous Exact v3.1 implementation is archived on the git tag `exact-v3.1` (`main` at `b548d58`). Inspect prior files with:

```sh
git show exact-v3.1:<path>
```

## Directory Layout

- `Cargo.toml` — Cargo workspace root (edition 2024, resolver 3, `unsafe_code = "forbid"`).
- `crates/kaizen-domain` — Pure domain layer (zero dependencies, zero I/O, zero SQL/HTTP/async).
- `crates/kaizen-app` — Application layer, hexagonal port traits, use cases, and `SyncCoordinator` (depends only on `kaizen-domain`).
- `crates/kaizen-adapter-sqlite` — Native SQLite v5 adapter (Phase 2).
- `crates/kaizen-adapter-supabase` — Supabase PostgREST/GoTrue adapter (Phase 2).
- `crates/kaizen-ffi` — Android UniFFI composition root (Phase 4).
- `crates/kaizen-wasm` — Web WASM composition root (Phase 3; must not depend on `kaizen-adapter-sqlite`).
- `apps/web` — Preact + Vite + TypeScript web frontend (Phase 3).
- `apps/android` — Kotlin + Jetpack Compose + `WorkManager` Android app (Phase 4).
- `infra/worker` — Cloudflare Worker (`index.ts` and `worker.test.ts`).
- `shared/assets`, `shared/strings` — Shared icons, fonts, and bilingual strings (`en.json`, `es.json`).
- `supabase/` — Kept at repository root so `supabase db push` and `supabase/.temp/` work unchanged.
- `docs/architecture.md` — ADR-001 covering architecture and sync design.
- `odd/tasks/v4-rust-hexagonal-monorepo.md` — Active feature logbook.

## Hexagonal Dependency Rule

- Never add dependencies (including I/O, SQL, HTTP, or async crates) to `crates/kaizen-domain`.
- `crates/kaizen-app` may depend only on `crates/kaizen-domain`.
- `crates/kaizen-wasm` must never depend on `crates/kaizen-adapter-sqlite`.
- Keep all technical artifacts (code, comments, docs, commits) in English. Use Conventional Commits without `Co-Authored-By` or AI attribution.

## Verification Commands

```sh
cargo test --workspace
cargo test -p kaizen-adapter-supabase --features native-http
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy -p kaizen-wasm --target wasm32-unknown-unknown -- -D warnings
cargo fmt --all -- --check
bun run --cwd apps/web typecheck
bun run build:web
bun test apps/web/src/ infra/worker/worker.test.ts
bash scripts/build-android-ffi.sh
cd apps/android && ./gradlew testDebugUnitTest assembleDebug
```

When interacting with Cloudflare, use the `cf` CLI (no Wrangler config file exists in this project).
