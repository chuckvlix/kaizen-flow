//! Android composition root exposing the Rust core via UniFFI (Phase 4).
//!
//! Wires `kaizen-app` with `kaizen-adapter-sqlite` and
//! `kaizen-adapter-supabase` (`native-http`) for Kotlin / Jetpack Compose and `WorkManager`.

pub mod controller;
pub mod dto;
pub mod error;
pub mod ffi_api;
pub mod runtime;

uniffi::setup_scaffolding!();

/// Returns the schema version exposed to the Android host.
pub const fn android_schema_version() -> u32 {
    let local = kaizen_adapter_sqlite::expected_schema_version();
    let remote = kaizen_adapter_supabase::expected_schema_version();
    assert!(
        local == remote,
        "local and remote adapter schema versions must match"
    );
    local
}

#[cfg(test)]
mod tests {
    use super::android_schema_version;

    #[test]
    fn android_schema_version_matches_adapters() {
        assert_eq!(
            android_schema_version(),
            kaizen_adapter_sqlite::expected_schema_version()
        );
        assert_eq!(
            android_schema_version(),
            kaizen_adapter_supabase::expected_schema_version()
        );
        assert_eq!(android_schema_version(), 5);
    }
}
