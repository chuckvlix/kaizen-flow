//! Native SQLite persistence adapter implementing `kaizen-app` storage ports.
//!
//! Phase 2 will add `rusqlite` and implement the v5 schema, migrations, and
//! pending outbox queries for native targets (including Android).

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
