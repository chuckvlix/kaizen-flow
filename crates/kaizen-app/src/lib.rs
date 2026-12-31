//! Application layer, hexagonal ports, use cases, and sync orchestration.
//!
//! Depends strictly on `kaizen-domain`. Infrastructure crates implement the
//! traits declared under [`ports`].

pub mod error;
pub mod memory;
pub mod ports;
pub mod sync;

/// Application use cases orchestrating domain rules and ports, implemented in `T1.3`.
pub mod use_cases {}

pub use error::AppError;
pub use ports::*;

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
