# Kaizen Flow Android (`apps/android`)

Native Android application built with **Kotlin**, **Jetpack Compose**, **Material 3**, **Android Keystore (AES-256-GCM)**, and **WorkManager**, consuming the shared Rust core via `crates/kaizen-ffi` (UniFFI 0.33).

## Prerequisites

- JDK 17+ (`ANDROID_HOME` configured with API 37.2 and NDK 27+).
- Rust targets: `rustup target add aarch64-linux-android x86_64-linux-android`.
- `SUPABASE_URL` and `SUPABASE_KEY` (public anon/publishable key) set in `apps/android/local.properties` or root `.env.local` (or passed as Gradle `-P` properties).

## Build & Test

1. Cross-compile `crates/kaizen-ffi` (`arm64-v8a`, `x86_64`) and generate `kaizen_ffi.kt`:

```sh
bash scripts/build-android-ffi.sh
```

2. Run JVM unit tests and build the debug APK:

```sh
cd apps/android && ./gradlew testDebugUnitTest assembleDebug
```

The debug APK is written to `apps/android/app/build/outputs/apk/debug/app-debug.apk`.

## Shared Resources

- `shared/strings/en.json` and `es.json` are wired directly into Android `assets/`.
- `shared/assets/fonts/` (`PlusJakartaSans.ttf`, `Inter.ttf`, `JetBrainsMono.ttf`) are copied at build time into generated `res/font/` resources (never duplicated in git).
- Generated `.so` files and `kaizen_ffi.kt` are gitignored.
