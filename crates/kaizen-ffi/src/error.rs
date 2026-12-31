//! UniFFI error mapping from hexagonal `AppError` and `DomainError`.

use std::fmt;

use kaizen_app::AppError;
use kaizen_domain::DomainError;

/// Error exposed across the UniFFI boundary to Kotlin.
///
/// Field is named `detail` instead of `message` so generated Kotlin subclasses do not collide
/// with `kotlin.Throwable.message`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Error)]
pub enum FfiError {
    Validation { detail: String },
    Conflict { detail: String },
    NotFound { detail: String },
    Storage { detail: String },
    Auth { detail: String },
    Network { detail: String },
    Internal { detail: String },
}

impl fmt::Display for FfiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Validation { detail }
            | Self::Conflict { detail }
            | Self::NotFound { detail }
            | Self::Storage { detail }
            | Self::Auth { detail }
            | Self::Network { detail }
            | Self::Internal { detail } => write!(f, "{detail}"),
        }
    }
}

impl std::error::Error for FfiError {}

impl From<DomainError> for FfiError {
    fn from(err: DomainError) -> Self {
        let detail = err.to_string();
        match err {
            DomainError::NotFound { .. } => Self::NotFound { detail },
            DomainError::AreaInUse { .. }
            | DomainError::TemplateInUse { .. }
            | DomainError::DuplicateArea(_)
            | DomainError::BlockOverlap { .. }
            | DomainError::LastMode => Self::Conflict { detail },
            DomainError::InvalidDateKey(_)
            | DomainError::InvalidTimeText(_)
            | DomainError::InvalidTimeRange { .. }
            | DomainError::InvalidShutdownMinute(_)
            | DomainError::EmptyField(_)
            | DomainError::InvalidWeeklyTarget { .. }
            | DomainError::InvalidActualMinutes(_)
            | DomainError::InvalidMove(_) => Self::Validation { detail },
        }
    }
}

impl From<AppError> for FfiError {
    fn from(err: AppError) -> Self {
        match err {
            AppError::Domain(d) => Self::from(d),
            AppError::Storage(detail) => Self::Storage { detail },
            AppError::Network(detail) => Self::Network { detail },
            AppError::Auth {
                status,
                code,
                message,
            } => Self::Auth {
                detail: format!("auth error ({status} {code}): {message}"),
            },
            AppError::Unauthenticated => Self::Auth {
                detail: "authentication required".to_owned(),
            },
            AppError::ForeignKeyViolation { table, detail } => Self::Internal {
                detail: format!("foreign key violation on {}: {detail}", table.as_str()),
            },
            AppError::Sync(detail) => Self::Internal { detail },
        }
    }
}
