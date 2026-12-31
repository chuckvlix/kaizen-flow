//! Supabase remote adapter implementing `kaizen-app` sync and auth ports.

pub mod auth;
pub mod codec;
pub mod config;
pub mod postgrest;
pub mod transport;

pub use auth::SupabaseAuthAdapter;
pub use config::SupabaseConfig;
pub use postgrest::SupabaseSyncAdapter;
pub use transport::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, InMemorySessionStore, SessionStore,
};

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
