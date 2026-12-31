//! Supabase remote adapter implementing `kaizen-app` sync and auth ports.
//!
//! Phase 2 will integrate PostgREST (RLS-scoped `sync_seq` pull/upsert) and
//! GoTrue authentication while keeping transport injectable for native and
//! WebAssembly runtimes.

/// Returns the schema version expected from the core application layer.
pub const fn expected_schema_version() -> u32 {
    kaizen_app::core_schema_version()
}

#[cfg(test)]
mod tests {
    use super::expected_schema_version;

    #[test]
    fn expected_schema_version_matches_core() {
        assert_eq!(expected_schema_version(), 5);
    }
}
