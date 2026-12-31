//! Typed application errors crossing hexagonal port boundaries.

use std::fmt;

use kaizen_domain::{DomainError, SyncTable};

/// Error returned by application use cases, ports, and the sync coordinator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppError {
    Domain(DomainError),
    Storage(String),
    Network(String),
    Auth {
        status: u16,
        code: String,
        message: String,
    },
    ForeignKeyViolation {
        table: SyncTable,
        detail: String,
    },
    Sync(String),
    Unauthenticated,
}

impl AppError {
    /// Whether the failure is a transient transport/network condition suitable for backoff retry.
    pub const fn is_retryable_network(&self) -> bool {
        matches!(self, Self::Network(_))
    }

    /// Whether the failure indicates the user session is missing or expired.
    pub const fn is_auth_expired(&self) -> bool {
        match self {
            Self::Unauthenticated => true,
            Self::Auth { status, .. } => *status == 401,
            _ => false,
        }
    }
}

impl From<DomainError> for AppError {
    fn from(err: DomainError) -> Self {
        Self::Domain(err)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Domain(err) => write!(f, "{err}"),
            Self::Storage(msg) => write!(f, "storage error: {msg}"),
            Self::Network(msg) => write!(f, "network error: {msg}"),
            Self::Auth {
                status,
                code,
                message,
            } => write!(f, "auth error ({status} {code}): {message}"),
            Self::ForeignKeyViolation { table, detail } => {
                write!(f, "foreign key violation on {}: {detail}", table.as_str())
            }
            Self::Sync(msg) => write!(f, "sync error: {msg}"),
            Self::Unauthenticated => write!(f, "authentication required"),
        }
    }
}

impl std::error::Error for AppError {}
