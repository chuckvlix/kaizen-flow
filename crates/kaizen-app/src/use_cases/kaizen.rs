//! Weekly Kaizen review and multi-week trend analytics use cases.

use kaizen_domain::{
    DomainError, KaizenReview, MultiWeekKaizenTrend, SyncMetadata, SyncState, WeeklyKaizenSummary,
    add_days, compute_multi_week_kaizen_trend, compute_weekly_kaizen_summary, get_iso_week_dates,
    get_iso_week_start, normalize_kaizen_window, parse_date_key,
};

use crate::error::AppError;
use crate::ports::{ClockPort, IdGeneratorPort, StorageOp, StoragePort, SyncRecord};
use crate::sync::monotonic_updated_at;
use crate::use_cases::{
    current_owner, load_day_blocks, load_goals, load_habit_logs, load_habits, load_kaizen_reviews,
    mark_guest_dirty_op,
};

/// Computes the weekly Kaizen summary for the ISO week starting on `week_start_key`.
pub async fn get_weekly_overview<S: StoragePort>(
    storage: &S,
    week_start_key: &str,
) -> Result<WeeklyKaizenSummary, AppError> {
    let week_dates = get_iso_week_dates(week_start_key)?;
    let start = week_dates[0].as_str();
    let end = week_dates[6].as_str();
    let goals = load_goals(storage).await?;
    let habits = load_habits(storage).await?;
    let blocks: Vec<_> = load_day_blocks(storage)
        .await?
        .into_iter()
        .filter(|b| {
            b.meta.is_active() && b.date_key.as_str() >= start && b.date_key.as_str() <= end
        })
        .collect();
    let logs: Vec<_> = load_habit_logs(storage)
        .await?
        .into_iter()
        .filter(|l| {
            l.meta.is_active() && l.date_key.as_str() >= start && l.date_key.as_str() <= end
        })
        .collect();
    Ok(compute_weekly_kaizen_summary(
        start, &goals, &habits, &blocks, &logs,
    ))
}

/// Computes the 4/12/24-week Kaizen trend ending on the ISO week of `anchor_date_key`.
pub async fn get_kaizen_range_trend<S: StoragePort>(
    storage: &S,
    anchor_date_key: &str,
    window_weeks: u32,
) -> Result<MultiWeekKaizenTrend, AppError> {
    let normalized = normalize_kaizen_window(window_weeks);
    let anchor_monday = get_iso_week_start(anchor_date_key)?;
    let start_monday = add_days(&anchor_monday, -((normalized as i32 - 1) * 7))?;
    let end_sunday = add_days(&anchor_monday, 6)?;

    let habits = load_habits(storage).await?;
    let blocks: Vec<_> = load_day_blocks(storage)
        .await?
        .into_iter()
        .filter(|b| {
            b.meta.is_active()
                && b.date_key.as_str() >= start_monday.as_str()
                && b.date_key.as_str() <= end_sunday.as_str()
        })
        .collect();
    let logs: Vec<_> = load_habit_logs(storage)
        .await?
        .into_iter()
        .filter(|l| {
            l.meta.is_active()
                && l.date_key.as_str() >= start_monday.as_str()
                && l.date_key.as_str() <= end_sunday.as_str()
        })
        .collect();
    Ok(compute_multi_week_kaizen_trend(
        &anchor_monday,
        normalized,
        &habits,
        &blocks,
        &logs,
    )?)
}

/// Reads an active Kaizen review for `week_start_key`.
pub async fn get_kaizen_review<S: StoragePort>(
    storage: &S,
    week_start_key: &str,
) -> Result<Option<KaizenReview>, AppError> {
    parse_date_key(week_start_key)?;
    let monday = get_iso_week_start(week_start_key)?;
    Ok(load_kaizen_reviews(storage)
        .await?
        .into_iter()
        .find(|r| r.meta.is_active() && r.week_start_key == monday))
}

/// Upserts or revives a weekly Kaizen review requiring at least one non-blank reflection note.
pub async fn save_kaizen_review<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    week_start_key: &str,
    keep_note: &str,
    adjust_note: &str,
) -> Result<KaizenReview, AppError> {
    let monday = get_iso_week_start(week_start_key)?;
    let keep = keep_note.trim();
    let adjust = adjust_note.trim();
    if keep.is_empty() && adjust.is_empty() {
        return Err(DomainError::EmptyField("keep_note or adjust_note").into());
    }

    let owner = current_owner(storage).await?;
    let existing = load_kaizen_reviews(storage)
        .await?
        .into_iter()
        .find(|r| r.week_start_key == monday);
    let now_ms = clock.now_ms();
    let review = if let Some(mut row) = existing {
        let ts = monotonic_updated_at(now_ms, Some(row.meta.updated_at));
        row.keep_note = keep.to_owned();
        row.adjust_note = adjust.to_owned();
        row.completed_at = Some(ts);
        row.meta.deleted_at = None;
        row.meta.user_id = row.meta.user_id.or(owner);
        row.meta.updated_at = ts;
        row.meta.sync_state = SyncState::Pending;
        row
    } else {
        KaizenReview {
            meta: SyncMetadata::new_pending(ids.next_id(), owner, now_ms),
            week_start_key: monday,
            keep_note: keep.to_owned(),
            adjust_note: adjust.to_owned(),
            completed_at: Some(now_ms),
        }
    };

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::KaizenReview(review.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(review)
}
