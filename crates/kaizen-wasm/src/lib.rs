//! WebAssembly composition root for the Preact web client (Phase 3).
//!
//! Intentionally does not depend on `kaizen-adapter-sqlite`; browser storage
//! (SQLite-WASM/OPFS or IndexedDB) and `fetch` transport will be injected via
//! `wasm-bindgen` adapters implementing `kaizen-app::ports`.

/// Returns the schema version exposed to the web host.
pub const fn web_schema_version() -> u32 {
    kaizen_adapter_supabase::expected_schema_version()
}

#[cfg(test)]
mod tests {
    use super::web_schema_version;

    #[test]
    fn web_schema_version_matches_supabase_adapter() {
        assert_eq!(web_schema_version(), 5);
    }
}
