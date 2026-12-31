# ADR-001: Hexagonal Rust Core Monorepo

## Context

Kaizen Flow originally ran on Exact (pre-beta experimental framework) with TypeScript domain/sync modules and generated Web/Android shells. The Exact runtime showed unreliable web-to-mobile synchronization and added opaque debugging overhead for an app meant for daily use.

The repository keeps its previous Exact implementation archived on the `exact-v3.1` git tag (pointing to `main` at `b548d58`) so historical behavior can be referenced anytime with `git show exact-v3.1:<path>`.

## Decision

Kaizen Flow v4 is implemented as a **Hexagonal Architecture** monorepo with a shared Rust core and native/standard platform UIs:

```text
kaizen-flow/
├── Cargo.toml                     # Workspace root (edition 2024, resolver 3, unsafe_code = forbid)
├── crates/
│   ├── kaizen-domain/             # Pure domain rules (zero I/O, zero external deps)
│   ├── kaizen-app/                # Ports, use cases, SyncCoordinator & SyncRunner (depends only on kaizen-domain)
│   ├── kaizen-adapter-sqlite/     # Native SQLite v5 adapter (WAL, incremental v1-v4 -> v5 migrations)
│   ├── kaizen-adapter-supabase/   # Transport-agnostic PostgREST + GoTrue adapter (optional native-http ureq)
│   ├── kaizen-ffi/                # Android UniFFI 0.33 composition root (unsafe_code = deny; zero hand-written unsafe)
│   └── kaizen-wasm/               # Web WASM composition root (IndexedDbStorage + fetch; NO sqlite/ureq/uniffi deps)
├── apps/
│   ├── android/                   # Kotlin + Jetpack Compose + Material 3 + WorkManager + Android Keystore
│   └── web/                       # Preact + Vite + TypeScript consuming crates/kaizen-wasm/pkg/
├── infra/
│   └── worker/                    # Cloudflare Worker (/health, ASSETS, keepalive cron)
├── scripts/
│   └── build-android-ffi.sh       # NDK cross-compile (arm64-v8a, x86_64) + uniffi-bindgen Kotlin output
├── shared/
│   ├── assets/                    # Icons and bundled fonts (Plus Jakarta Sans, Inter, JetBrains Mono)
│   └── strings/                   # en.json and es.json i18n source
├── supabase/                      # Kept at root so supabase CLI & .temp link work unchanged
└── docs/
    └── architecture.md
```

## Dependency & Safety Rules

All dependencies point inward and are enforced at compile time:

- `kaizen-domain` has zero dependencies (no I/O, SQL, HTTP, or async runtime).
- `kaizen-app` depends only on `kaizen-domain` and defines port traits (`StoragePort`, `RemoteSyncPort`, `AuthPort`, `ClockPort`, `IdGeneratorPort`, `SyncEventSink`).
- Adapter crates (`kaizen-adapter-sqlite`, `kaizen-adapter-supabase`) depend only on `kaizen-domain` and `kaizen-app`; `ureq` is strictly optional under `native-http`.
- Composition roots assemble adapters for each target:
  - `kaizen-ffi` wires `kaizen-app` + `kaizen-adapter-sqlite` + `kaizen-adapter-supabase` (`native-http`) for Android.
  - `kaizen-wasm` wires `kaizen-app` + `kaizen-adapter-supabase` (browser `fetch`) + `IndexedDbStorage` for Web and excludes `kaizen-adapter-sqlite`, `ureq`, and `uniffi`.
- Root `Cargo.toml` sets `unsafe_code = "forbid"` for 5 crates. Only `crates/kaizen-ffi/Cargo.toml` overrides to `unsafe_code = "deny"` to allow UniFFI 0.33 macro expansions, with zero hand-written `unsafe` anywhere in `crates/`.

## Implemented Sync Architecture (`SyncCoordinator` & `SyncRunner`)

1. **Local-first atomic writes:** Mutations persist locally with `sync_state = 'pending'` (SQLite transactions on Android; single `readwrite` IndexedDB transaction over `records` + `sync_meta` on Web that aborts on staging error and updates the in-memory cache only after `tx.oncomplete`).
2. **Automatic triggers:**
   - Every mutation in `WebAppController` and `NativeAppController` returns a `SyncDirective` (`None`, `RunNow`, `ScheduleTimer`).
   - Web (`KaizenClient`) schedules debounced timers and triggers pulls on `focus`, `visibilitychange`, and `online`.
   - Android (`KaizenRepository` + `KaizenRuntime`) pairs debounced coroutine timers with `WorkManager` (`NetworkType.CONNECTED`, 15-minute periodic sync, exponential backoff on any sync error), `ON_RESUME`, and `ConnectivityManager.registerDefaultNetworkCallback`.
3. **Single-flight + resilient auth/network handling:**
   - `SyncCoordinator` serializes sync cycles, enforces foreground cooldowns, coalesces mutations during in-flight syncs, and applies exponential backoff on transient failures (including HTTP `429` and `5xx`).
   - `SupabaseAuthAdapter` guards rotating refresh tokens with an RAII single-flight `RefreshGuard` so cancellations never leave refresh permanently locked.
   - Android persists GoTrue sessions encrypted with a hardware-backed `AndroidKeyStore` AES-256-GCM key (`android:allowBackup="false"`).
4. **Tombstone & conflict convergence:** Remote upserts honor PostgREST `on_conflict` targets (`id`, `user_id,date_key`, `user_id,habit_id,date_key`, `user_id,week_start_key`) with strictly ordered `sync_seq` cursors, verified end-to-end across Web and Android in `crates/kaizen-ffi/tests/web_android_e2e_sync.rs`.

## Repository Conventions

- `supabase/` remains at the repository root so `supabase db push` and `supabase db advisors` run without path flags and keep untracked `supabase/.temp/` link state intact.
- `exact-v3.1` preserves the full Exact v3.1 codebase and tests for side-by-side historical reference.
- Live client builds require explicit `SUPABASE_URL` and `SUPABASE_KEY` (public anon/publishable key only) with no localhost fallback.
