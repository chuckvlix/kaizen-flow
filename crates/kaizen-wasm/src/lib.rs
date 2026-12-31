//! WebAssembly composition root for the Preact web client.
//!
//! Intentionally does not depend on `kaizen-adapter-sqlite` or `native-http`;
//! browser storage (IndexedDB) and `fetch` transport are wired only on `wasm32`.

pub mod controller;
pub mod dto;

#[cfg(target_arch = "wasm32")]
pub mod browser_http;
#[cfg(target_arch = "wasm32")]
pub mod browser_storage;
#[cfg(target_arch = "wasm32")]
pub mod wasm_api;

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
