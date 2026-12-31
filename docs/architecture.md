# ADR-001: Hexagonal Rust Core Monorepo

## Context

Kaizen Flow originally ran on Exact (pre-beta experimental framework) with TypeScript domain/sync modules and generated Web/Android shells. The Exact runtime showed unreliable web-to-mobile synchronization and added opaque debugging overhead for an app meant for daily use.

The repository keeps its previous Exact implementation archived on the `exact-v3.1` git tag (pointing to `main` at `b548d58`) so historical behavior can be referenced anytime with `git show exact-v3.1:<path>`.

## Decision

Rewrite Kaizen Flow on `feat/rust-monorepo` as a **Hexagonal Architecture** monorepo with a shared Rust core and native/standard platform UIs:

```text
kaizen-flow/
├── Cargo.toml                     # Workspace root (edition 2024, resolver 3, unsafe_code = forbid)
├── crates/
│   ├── kaizen-domain/             # Pure domain rules (zero I/O, zero external deps)
│   ├── kaizen-app/                # Ports, use cases, SyncCoordinator (depends only on kaizen-domain)
│   ├── kaizen-adapter-sqlite/     # Native SQLite v5 adapter (Phase 2)
│   ├── kaizen-adapter-supabase/   # PostgREST + GoTrue adapter (Phase 2)
│   ├── kaizen-ffi/                # Android UniFFI composition root (Phase 4)
│   └── kaizen-wasm/               # Web WASM composition root (Phase 3; NO sqlite adapter dep)
├── apps/
│   ├── android/                   # Kotlin + Jetpack Compose + WorkManager (Phase 4)
│   └── web/                       # Preact + Vite + TypeScript (Phase 3)
├── infra/
│   └── worker/                    # Cloudflare Worker (/health, ASSETS, keepalive cron)
├── shared/
│   ├── assets/                    # Icons and bundled fonts
│   └── strings/                   # en.json and es.json i18n source
├── supabase/                      # Kept at root so supabase CLI & .temp link work unchanged
└── docs/
    └── architecture.md
```

## Dependency Rule

All dependencies point inward:

- `kaizen-domain` has zero dependencies (no I/O, SQL, HTTP, or async runtime).
- `kaizen-app` depends only on `kaizen-domain` and defines port traits (`StoragePort`, `RemoteSyncPort`, `AuthPort`, `ClockPort`, `SyncEventSink`).
- Adapter crates (`kaizen-adapter-sqlite`, `kaizen-adapter-supabase`) depend on `kaizen-domain` and `kaizen-app`.
- Composition roots assemble adapters for each target:
  - `kaizen-ffi` wires `kaizen-app` + `kaizen-adapter-sqlite` + `kaizen-adapter-supabase` for Android.
  - `kaizen-wasm` wires `kaizen-app` + `kaizen-adapter-supabase` for Web and intentionally excludes `kaizen-adapter-sqlite` (browsers use SQLite-WASM/OPFS or IndexedDB).

## Automatic Sync Design (`SyncCoordinator`)

To replace manual-only syncing, `kaizen-app::sync` will implement an outbox + single-flight coordinator:

1. **Local-first writes:** mutations persist locally with `sync_state = 'pending'` and emit a change event.
2. **Automatic triggers:** debounced post-mutation flush, foreground/reconnect pull, Android `WorkManager` background sync, and manual sync fallback with explicit status/error reporting.
3. **Single-flight + idempotency:** serialized sync execution prevents concurrent runs from racing per-table `sync_seq` cursors, with exponential backoff on network failure.

## Repository Conventions

- `supabase/` remains at the repository root so `supabase db push` and `supabase db advisors` run without path flags and keep untracked `supabase/.temp/` link state intact.
- `exact-v3.1` preserves the full Exact v3.1 codebase and tests for side-by-side porting reference.
