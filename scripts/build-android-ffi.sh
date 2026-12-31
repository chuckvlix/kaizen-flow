#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK_ROOT="${ANDROID_HOME:-$HOME/Library/Android/sdk}"

if [[ -n "${ANDROID_NDK_HOME:-}" ]]; then
  NDK_DIR="$ANDROID_NDK_HOME"
elif [[ -d "$SDK_ROOT/ndk" ]]; then
  LATEST_NDK="$(ls -1 "$SDK_ROOT/ndk" | sort -V | tail -n 1)"
  NDK_DIR="$SDK_ROOT/ndk/$LATEST_NDK"
else
  echo "error: Android NDK not found. Set ANDROID_NDK_HOME or install NDK under $SDK_ROOT/ndk." >&2
  exit 1
fi

PREBUILT_ROOT="$NDK_DIR/toolchains/llvm/prebuilt"
if [[ -d "$PREBUILT_ROOT/darwin-arm64/bin" ]]; then
  LLVM_BIN="$PREBUILT_ROOT/darwin-arm64/bin"
elif [[ -d "$PREBUILT_ROOT/darwin-x86_64/bin" ]]; then
  LLVM_BIN="$PREBUILT_ROOT/darwin-x86_64/bin"
elif [[ -d "$PREBUILT_ROOT/linux-x86_64/bin" ]]; then
  LLVM_BIN="$PREBUILT_ROOT/linux-x86_64/bin"
else
  echo "error: LLVM prebuilt toolchain not found under $PREBUILT_ROOT." >&2
  exit 1
fi

API_LEVEL="${ANDROID_API_LEVEL:-26}"
AARCH64_CC="$LLVM_BIN/aarch64-linux-android${API_LEVEL}-clang"
X86_64_CC="$LLVM_BIN/x86_64-linux-android${API_LEVEL}-clang"
LLVM_AR="$LLVM_BIN/llvm-ar"

export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$AARCH64_CC"
export CC_aarch64_linux_android="$AARCH64_CC"
export AR_aarch64_linux_android="$LLVM_AR"

export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$X86_64_CC"
export CC_x86_64_linux_android="$X86_64_CC"
export AR_x86_64_linux_android="$LLVM_AR"

cd "$REPO_ROOT"

cargo build -p kaizen-ffi --release --target aarch64-linux-android
cargo build -p kaizen-ffi --release --target x86_64-linux-android

JNILIBS_DIR="$REPO_ROOT/apps/android/app/src/main/jniLibs"
mkdir -p "$JNILIBS_DIR/arm64-v8a" "$JNILIBS_DIR/x86_64"

cp "$REPO_ROOT/target/aarch64-linux-android/release/libkaizen_ffi.so" "$JNILIBS_DIR/arm64-v8a/libkaizen_ffi.so"
cp "$REPO_ROOT/target/x86_64-linux-android/release/libkaizen_ffi.so" "$JNILIBS_DIR/x86_64/libkaizen_ffi.so"

KOTLIN_OUT="$REPO_ROOT/apps/android/app/src/main/java"
mkdir -p "$KOTLIN_OUT"

cargo run -p kaizen-ffi --features bindgen-cli --bin uniffi-bindgen -- generate \
  --library "$JNILIBS_DIR/arm64-v8a/libkaizen_ffi.so" \
  --language kotlin \
  --no-format \
  --out-dir "$KOTLIN_OUT"

echo "Built Android native libraries and UniFFI Kotlin bindings successfully."
