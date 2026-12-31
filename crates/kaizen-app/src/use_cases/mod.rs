//! Application use cases implementing Kaizen Flow v5 business workflows.
//!
//! Every mutating use case validates invariants, uses monotonic `updated_at`
//! timestamps, marks rows `SyncState::Pending`, marks `guest_pristine = "0"`,
//! and commits changes in a single atomic [`StoragePort::apply_batch`] call.

pub mod account;
pub mod goals;
pub mod kaizen;
pub mod modes;
pub mod seeding;
pub mod today;

use kaizen_domain::{
    BlockTemplate, DayBlock, DayInstance, DayMode, DomainError, Goal, GoalArea, Habit, HabitLog,
    KaizenReview, ModeBlock, SyncTable,
};

use crate::error::AppError;
use crate::ports::{StorageOp, StoragePort, SyncRecord};
use crate::sync::{META_GUEST_PRISTINE, META_OWNER_USER_ID};

pub(crate) fn mark_guest_dirty_op() -> StorageOp {
    StorageOp::SetSyncMeta {
        key: META_GUEST_PRISTINE.to_owned(),
        value: "0".to_owned(),
    }
}

pub(crate) fn require_non_empty<'a>(
    raw: &'a str,
    field: &'static str,
) -> Result<&'a str, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(DomainError::EmptyField(field).into());
    }
    Ok(trimmed)
}

pub(crate) fn validate_time_range(start_minute: i32, end_minute: i32) -> Result<(), AppError> {
    if !(0..1440).contains(&start_minute) || end_minute <= start_minute || end_minute > 1440 {
        return Err(DomainError::InvalidTimeRange {
            start: start_minute,
            end: end_minute,
        }
        .into());
    }
    Ok(())
}

pub(crate) async fn current_owner<S: StoragePort>(storage: &S) -> Result<Option<String>, AppError> {
    Ok(storage
        .get_sync_meta(META_OWNER_USER_ID)
        .await?
        .filter(|s| !s.is_empty()))
}

pub(crate) async fn load_goal_areas<S: StoragePort>(
    storage: &S,
) -> Result<Vec<GoalArea>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::GoalAreas)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::GoalArea(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_day_modes<S: StoragePort>(storage: &S) -> Result<Vec<DayMode>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::DayModes)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::DayMode(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_goals<S: StoragePort>(storage: &S) -> Result<Vec<Goal>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::Goals)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::Goal(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_block_templates<S: StoragePort>(
    storage: &S,
) -> Result<Vec<BlockTemplate>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::BlockTemplates)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::BlockTemplate(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_mode_blocks<S: StoragePort>(
    storage: &S,
) -> Result<Vec<ModeBlock>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::ModeBlocks)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::ModeBlock(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_day_instances<S: StoragePort>(
    storage: &S,
) -> Result<Vec<DayInstance>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::DayInstances)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::DayInstance(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_day_blocks<S: StoragePort>(
    storage: &S,
) -> Result<Vec<DayBlock>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::DayBlocks)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::DayBlock(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_habits<S: StoragePort>(storage: &S) -> Result<Vec<Habit>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::Habits)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::Habit(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_habit_logs<S: StoragePort>(
    storage: &S,
) -> Result<Vec<HabitLog>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::HabitLogs)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::HabitLog(v) => Some(v),
            _ => None,
        })
        .collect())
}

pub(crate) async fn load_kaizen_reviews<S: StoragePort>(
    storage: &S,
) -> Result<Vec<KaizenReview>, AppError> {
    Ok(storage
        .list_all_records(SyncTable::KaizenReviews)
        .await?
        .into_iter()
        .filter_map(|r| match r {
            SyncRecord::KaizenReview(v) => Some(v),
            _ => None,
        })
        .collect())
}
