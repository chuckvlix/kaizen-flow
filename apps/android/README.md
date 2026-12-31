# Kaizen Flow Android (`apps/android`)

Native Android application built with **Kotlin**, **Jetpack Compose**, **Material 3**, and **WorkManager**, consuming the shared Rust core via `crates/kaizen-ffi` (UniFFI).

## Phase 4 Plan

- Configure Android NDK and `cargo-ndk` to cross-compile `crates/kaizen-ffi` (`arm64-v8a`, `x86_64`).
- Generate Kotlin bindings with UniFFI from `crates/kaizen-ffi`.
- Build Jetpack Compose screens reusing icons, fonts, and bilingual copy from `shared/assets/` and `shared/strings/`.
- Schedule background automatic sync via `WorkManager` with `NetworkType.CONNECTED` constraints calling the core `SyncCoordinator`.
