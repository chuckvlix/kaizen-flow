//! Application layer, hexagonal ports, use cases, and sync orchestration.
//!
//! Depends strictly on `kaizen-domain`. Infrastructure crates implement the
//! traits declared under [`ports`].

/// Hexagonal port traits (`StoragePort`, `RemoteSyncPort`, `AuthPort`,
/// `ClockPort`, `SyncEventSink`) to be implemented in Phase 1.
pub mod ports {}

/// Automatic `SyncCoordinator` (outbox, debounce, and single-flight cycle)
/// to be implemented in Phase 1.
pub mod sync {}

/// Application use cases orchestrating domain rules and ports, to be
/// implemented in Phase 1.
pub mod use_cases {}

/// Re-exports the canonical schema version from `kaizen-domain`.
pub const fn core_schema_version() -> u32 {
    kaizen_domain::SCHEMA_VERSION
}

#[cfg(test)]
mod tests {
    use super::core_schema_version;

    #[test]
    fn core_schema_version_matches_domain() {
        assert_eq!(core_schema_version(), kaizen_domain::SCHEMA_VERSION);
    }
}
