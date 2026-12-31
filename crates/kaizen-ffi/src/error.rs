//! UniFFI error mapping from hexagonal `AppError` and `DomainError`.

use std::fmt;

use kaizen_app::AppError;
use kaizen_domain::DomainError;

/// Error exposed across the UniFFI boundary to Kotlin.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Error)]
pub enum FfiError {
    Validation { message: String },
    Conflict { message: String },
    NotFound { message: String },
    Storage { message: String },
    Auth { message: String },
    Network { message: String },
    Internal { message: String },
}

impl fmt::Display for FfiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Validation { message }
            | Self::Conflict { message }
            | Self::NotFound { message }
            | Self::Storage { message }
            | Self::Auth { message }
            | Self::Network { message }
            | Self::Internal { message } => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for FfiError {}

impl From<DomainError> for FfiError {
    fn from(err: DomainError) -> Self {
        let message = err.to_string();
        match err {
            DomainError::NotFound { .. } => Self::NotFound { message },
            DomainError::AreaInUse { .. }
            | DomainError::TemplateInUse { .. }
            | DomainError::DuplicateArea(_)
            | DomainError::BlockOverlap { .. }
            | DomainError::LastMode => Self::Conflict { message },
            DomainError::InvalidDateKey(_)
            | DomainError::InvalidTimeText(_)
            | DomainError::InvalidTimeRange { .. }
            | DomainError::InvalidShutdownMinute(_)
            | DomainError::EmptyField(_)
            | DomainError::InvalidWeeklyTarget { .. }
            | DomainError::InvalidActualMinutes(_)
            | DomainError::InvalidMove(_) => Self::Validation { message },
        }
    }
}

impl From<AppError> for FfiError {
    fn from(err: AppError) -> Self {
        match err {
            AppError::Domain(d) => Self::from(d),
            AppError::Storage(msg) => Self::Storage { message: msg },
            AppError::Network(msg) => Self::Network { message: msg },
            AppError::Auth {
                status,
                code,
                message,
            } => Self::Auth {
                message: format!("auth error ({status} {code}): {message}"),
            },
            AppError::Unauthenticated => Self::Auth {
                message: "authentication required".to_owned(),
            },
            AppError::ForeignKeyViolation { table, detail } => Self::Internal {
                message: format!("foreign key violation on {}: {detail}", table.as_str()),
            },
            AppError::Sync(msg) => Self::Internal { message: msg },
        }
    }
}
