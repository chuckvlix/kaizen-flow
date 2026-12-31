//! Pure domain core for Kaizen Flow.
//!
//! This crate enforces zero I/O, zero SQL, zero HTTP, zero async runtime, and
//! zero external dependencies so all business rules compile identically for
//! native targets and WebAssembly.

/// Canonical local/remote schema version matching Supabase migrations v5.
pub const SCHEMA_VERSION: u32 = 5;

#[cfg(test)]
mod tests {
    use super::SCHEMA_VERSION;

    #[test]
    fn schema_version_matches_supabase_v5() {
        assert_eq!(SCHEMA_VERSION, 5);
    }
}
