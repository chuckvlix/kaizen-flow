//! Native SQLite persistence adapter implementing `kaizen-app` storage ports.

pub mod schema;
pub mod storage;

pub use schema::SCHEMA_VERSION;
pub use storage::SqliteStorage;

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
