//! Pure scheduling logic: day mode selection, lazy materialization, moves, overlaps, and drag/resize math.

use crate::dates::{block_duration_minutes, get_weekday};
use crate::types::{
    BlockStatus, DayBlock, DayInstance, DayMode, DomainError, FrictionTag, ModeBlock, SyncMetadata,
};

/// Default soft shutdown minute (`19:00`) when no day mode is available.
pub const DEFAULT_SHUTDOWN_MINUTE: i32 = 1140;

/// Minimal time-interval view shared across overlap checks and drag/resize calculations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimeRangeBlock {
    pub id: String,
    pub title: String,
    pub start_minute: i32,
    pub end_minute: i32,
}

impl From<&DayBlock> for TimeRangeBlock {
    fn from(b: &DayBlock) -> Self {
        Self {
            id: b.meta.id.clone(),
            title: b.title.clone(),
            start_minute: b.start_minute,
            end_minute: b.end_minute,
        }
    }
}

impl From<&ModeBlock> for TimeRangeBlock {
    fn from(b: &ModeBlock) -> Self {
        Self {
            id: b.meta.id.clone(),
            title: b.title.clone(),
            start_minute: b.start_minute,
            end_minute: b.end_minute,
        }
    }
}

/// Output of switching a day's active mode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModeSwitchPlan {
    pub deleted_block_ids: Vec<String>,
    pub created_blocks: Vec<DayBlock>,
}

/// Output of moving a block from one day to another.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveBlockPlan {
    pub updated_source: DayBlock,
    pub created_target: DayBlock,
}

/// Selects the best active [`DayMode`] for `date_key`:
/// weekday match -> `is_default` -> first active by `sort_order ASC`.
pub fn select_mode_for_date<'a>(
    modes: &'a [DayMode],
    date_key: &str,
) -> Result<Option<&'a DayMode>, DomainError> {
    let weekday = get_weekday(date_key)?;
    let mut active: Vec<&DayMode> = modes.iter().filter(|m| m.meta.is_active()).collect();
    if active.is_empty() {
        return Ok(None);
    }
    active.sort_by_key(|m| (m.sort_order, m.meta.id.as_str()));
    if let Some(matched) = active.iter().find(|m| m.weekdays.contains(&weekday)) {
        return Ok(Some(*matched));
    }
    if let Some(default_mode) = active.iter().find(|m| m.is_default) {
        return Ok(Some(*default_mode));
    }
    Ok(Some(active[0]))
}

/// Builds a new pending [`DayInstance`] for `date_key`.
pub fn create_day_instance(
    date_key: &str,
    mode: Option<&DayMode>,
    now_ms: i64,
    next_id: &mut impl FnMut() -> String,
    user_id: Option<String>,
) -> DayInstance {
    DayInstance {
        meta: SyncMetadata::new_pending(next_id(), user_id, now_ms),
        date_key: date_key.to_owned(),
        mode_id: mode.map(|m| m.meta.id.clone()),
        shutdown_minute: mode.map_or(DEFAULT_SHUTDOWN_MINUTE, |m| m.shutdown_minute),
        shutdown_completed_at: None,
        reflection_note: String::new(),
    }
}

/// Materializes active `mode_blocks` into pending [`DayBlock`] instances for `date_key`.
///
/// Materialized blocks always start decoupled from goals (`goal_id = None`),
/// matching Exact v3.1 decoupled goal linking.
pub fn materialize_day_blocks(
    mode_blocks: &[ModeBlock],
    date_key: &str,
    now_ms: i64,
    next_id: &mut impl FnMut() -> String,
    user_id: Option<String>,
) -> Vec<DayBlock> {
    let mut active: Vec<&ModeBlock> = mode_blocks.iter().filter(|b| b.meta.is_active()).collect();
    active.sort_by_key(|b| (b.start_minute, b.sort_order, b.meta.id.as_str()));

    active
        .into_iter()
        .map(|mb| DayBlock {
            meta: SyncMetadata::new_pending(next_id(), user_id.clone(), now_ms),
            date_key: date_key.to_owned(),
            source_mode_block_id: Some(mb.meta.id.clone()),
            goal_id: None,
            title: mb.title.clone(),
            category: mb.category,
            color: mb.color,
            start_minute: mb.start_minute,
            end_minute: mb.end_minute,
            status: BlockStatus::Planned,
            actual_minutes: 0,
            moved_to_date: None,
            is_overtime: false,
            friction_tag: None,
            friction_note: String::new(),
        })
        .collect()
}

/// Plans switching `date_key` to a new set of mode blocks.
///
/// Deletes only active `planned` template-sourced blocks on `date_key`,
/// preserving completed/partial/moved/skipped blocks and ad-hoc blocks.
pub fn plan_mode_switch(
    existing_blocks: &[DayBlock],
    new_mode_blocks: &[ModeBlock],
    date_key: &str,
    now_ms: i64,
    next_id: &mut impl FnMut() -> String,
    user_id: Option<String>,
) -> ModeSwitchPlan {
    let deleted_block_ids = existing_blocks
        .iter()
        .filter(|b| {
            b.meta.is_active()
                && b.date_key == date_key
                && b.status == BlockStatus::Planned
                && b.source_mode_block_id.is_some()
        })
        .map(|b| b.meta.id.clone())
        .collect();

    let created_blocks =
        materialize_day_blocks(new_mode_blocks, date_key, now_ms, next_id, user_id);
    ModeSwitchPlan {
        deleted_block_ids,
        created_blocks,
    }
}

/// Half-open `[start, end)` overlap check; adjacent intervals do not overlap.
pub fn find_overlapping_block<'a>(
    blocks: &'a [TimeRangeBlock],
    start_minute: i32,
    end_minute: i32,
    exclude_id: Option<&str>,
) -> Option<&'a TimeRangeBlock> {
    blocks.iter().find(|b| {
        if let Some(ex) = exclude_id
            && b.id == ex
        {
            return false;
        }
        start_minute < b.end_minute && b.start_minute < end_minute
    })
}

/// Parameters for moving a [`DayBlock`] to another calendar day.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveBlockParams<'a> {
    pub target_date_key: &'a str,
    pub friction_tag: Option<FrictionTag>,
    pub friction_note: &'a str,
    pub now_ms: i64,
    pub target_start: Option<i32>,
    pub target_end: Option<i32>,
}

/// Plans moving `source_block` to `params.target_date_key` with optional target start/end overrides.
pub fn plan_move_block_to_date(
    source_block: &DayBlock,
    params: &MoveBlockParams<'_>,
    next_id: &mut impl FnMut() -> String,
) -> MoveBlockPlan {
    let duration = block_duration_minutes(source_block.start_minute, source_block.end_minute);
    let start = params.target_start.unwrap_or(source_block.start_minute);
    let end = params
        .target_end
        .unwrap_or_else(|| (start + duration).min(1440));

    let mut updated_source = source_block.clone();
    updated_source.status = BlockStatus::Moved;
    updated_source.actual_minutes = 0;
    updated_source.moved_to_date = Some(params.target_date_key.to_owned());
    updated_source.friction_tag = params.friction_tag;
    updated_source.friction_note = params.friction_note.to_owned();
    updated_source.meta.updated_at = params.now_ms;
    updated_source.meta.sync_state = crate::types::SyncState::Pending;

    let created_target = DayBlock {
        meta: SyncMetadata::new_pending(
            next_id(),
            source_block.meta.user_id.clone(),
            params.now_ms,
        ),
        date_key: params.target_date_key.to_owned(),
        source_mode_block_id: None,
        goal_id: source_block.goal_id.clone(),
        title: source_block.title.clone(),
        category: source_block.category,
        color: source_block.color,
        start_minute: start,
        end_minute: end,
        status: BlockStatus::Planned,
        actual_minutes: 0,
        moved_to_date: None,
        is_overtime: false,
        friction_tag: None,
        friction_note: String::new(),
    };

    MoveBlockPlan {
        updated_source,
        created_target,
    }
}

/// Snaps an integer minute value to the nearest multiple of 5 clamped to `[0, 1440]`.
///
/// Uses integer arithmetic `(minute + 2).div_euclid(5) * 5`, matching JavaScript
/// `Math.round(minute / 5) * 5` (e.g., `62 -> 60`, `63 -> 65`).
pub fn snap_minute_to_5(minute: i32) -> i32 {
    ((minute + 2).div_euclid(5) * 5).clamp(0, 1440)
}

/// Computes the nearest valid non-overlapping `[start, end)` after dragging a block by `delta_minutes`.
pub fn compute_non_overlapping_move(
    blocks: &[TimeRangeBlock],
    block_id: &str,
    orig_start: i32,
    orig_end: i32,
    delta_minutes: i32,
) -> (i32, i32) {
    let duration = (orig_end - orig_start).max(5);
    let max_start = (1440 - duration).max(0);
    let desired = snap_minute_to_5(orig_start + delta_minutes).clamp(0, max_start);

    let others: Vec<&TimeRangeBlock> = blocks.iter().filter(|b| b.id != block_id).collect();
    let overlaps = |start: i32| -> bool {
        let end = start + duration;
        others
            .iter()
            .any(|b| start < b.end_minute && b.start_minute < end)
    };

    if !overlaps(desired) {
        return (desired, desired + duration);
    }

    let mut candidates = Vec::with_capacity(2 + others.len() * 2);
    candidates.push(0);
    candidates.push(max_start);
    for other in &others {
        candidates.push(other.end_minute);
    }
    for other in &others {
        candidates.push(other.start_minute - duration);
    }

    let mut best: Option<i32> = None;
    for c in candidates {
        if c < 0 || c + duration > 1440 || overlaps(c) {
            continue;
        }
        best = match best {
            None => Some(c),
            Some(prev) => {
                let key_c = ((c - desired).abs(), (c - orig_start).abs());
                let key_prev = ((prev - desired).abs(), (prev - orig_start).abs());
                if key_c < key_prev {
                    Some(c)
                } else {
                    Some(prev)
                }
            }
        };
    }

    match best {
        Some(start) => (start, start + duration),
        None => (orig_start, orig_end),
    }
}

/// Computes a valid non-overlapping start minute when resizing the top edge of a block.
pub fn compute_non_overlapping_resize_start(
    blocks: &[TimeRangeBlock],
    block_id: &str,
    orig_start: i32,
    orig_end: i32,
    delta_minutes: i32,
) -> i32 {
    let min_bound = blocks
        .iter()
        .filter(|b| b.id != block_id && b.end_minute <= orig_start)
        .map(|b| b.end_minute)
        .max()
        .unwrap_or(0);
    let snapped = snap_minute_to_5(orig_start + delta_minutes);
    snapped.min(orig_end - 5).max(min_bound)
}

/// Computes a valid non-overlapping end minute when resizing the bottom edge of a block.
pub fn compute_non_overlapping_resize_end(
    blocks: &[TimeRangeBlock],
    block_id: &str,
    orig_start: i32,
    orig_end: i32,
    delta_minutes: i32,
) -> i32 {
    let max_bound = blocks
        .iter()
        .filter(|b| b.id != block_id && b.start_minute >= orig_end)
        .map(|b| b.start_minute)
        .min()
        .unwrap_or(1440);
    let snapped = snap_minute_to_5(orig_end + delta_minutes);
    snapped.max(orig_start + 5).min(max_bound)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{BlockCategory, BlockColor, SyncState};

    fn make_mode(id: &str, weekdays: Vec<u8>, is_default: bool, sort_order: i32) -> DayMode {
        DayMode {
            meta: SyncMetadata::new_pending(id.to_owned(), None, 100),
            name: id.to_owned(),
            shutdown_minute: 1140,
            weekdays,
            is_default,
            sort_order,
        }
    }

    #[test]
    fn selects_mode_by_weekday_then_default_then_sort_order() {
        let modes = vec![
            make_mode("weekend", vec![0, 6], false, 1),
            make_mode("workday", vec![1, 2, 3, 4, 5], true, 0),
        ];
        // 2026-12-27 is Sunday (0), 2026-12-28 is Monday (1)
        assert_eq!(
            select_mode_for_date(&modes, "2026-12-27")
                .unwrap()
                .unwrap()
                .meta
                .id,
            "weekend"
        );
        assert_eq!(
            select_mode_for_date(&modes, "2026-12-28")
                .unwrap()
                .unwrap()
                .meta
                .id,
            "workday"
        );
    }

    #[test]
    fn materialize_always_decouples_goal_id_and_mode_switch_preserves_progress() {
        let mut seq = 0u32;
        let mut next_id = || {
            seq += 1;
            format!("id-{seq}")
        };
        let mb = ModeBlock {
            meta: SyncMetadata::new_pending("mb1".to_owned(), None, 100),
            mode_id: "m1".to_owned(),
            template_id: None,
            title: "Deep Work".to_owned(),
            category: BlockCategory::DeepWork,
            color: BlockColor::Obsidian,
            start_minute: 540,
            end_minute: 660,
            goal_id: Some("legacy-goal".to_owned()),
            sort_order: 0,
        };
        let materialized = materialize_day_blocks(
            std::slice::from_ref(&mb),
            "2026-12-28",
            200,
            &mut next_id,
            None,
        );
        assert_eq!(materialized.len(), 1);
        assert_eq!(materialized[0].goal_id, None);
        assert_eq!(materialized[0].source_mode_block_id.as_deref(), Some("mb1"));

        let mut done_block = materialized[0].clone();
        done_block.meta.id = "b-done".to_owned();
        done_block.status = BlockStatus::Done;
        let mut adhoc_block = materialized[0].clone();
        adhoc_block.meta.id = "b-adhoc".to_owned();
        adhoc_block.source_mode_block_id = None;
        let planned_template = materialized[0].clone();

        let plan = plan_mode_switch(
            &[done_block, adhoc_block, planned_template.clone()],
            &[mb],
            "2026-12-28",
            300,
            &mut next_id,
            None,
        );
        assert_eq!(plan.deleted_block_ids, vec![planned_template.meta.id]);
        assert_eq!(plan.created_blocks.len(), 1);
    }

    #[test]
    fn overlap_snap_move_and_resize_behave_deterministically() {
        let blocks = vec![
            TimeRangeBlock {
                id: "a".to_owned(),
                title: "A".to_owned(),
                start_minute: 480,
                end_minute: 540,
            },
            TimeRangeBlock {
                id: "b".to_owned(),
                title: "B".to_owned(),
                start_minute: 540,
                end_minute: 600,
            },
            TimeRangeBlock {
                id: "c".to_owned(),
                title: "C".to_owned(),
                start_minute: 660,
                end_minute: 720,
            },
        ];
        // Adjacent intervals do not overlap.
        assert!(find_overlapping_block(&blocks, 540, 600, Some("b")).is_none());
        assert_eq!(
            find_overlapping_block(&blocks, 539, 550, Some("b"))
                .unwrap()
                .id,
            "a"
        );

        assert_eq!(snap_minute_to_5(62), 60);
        assert_eq!(snap_minute_to_5(63), 65);
        assert_eq!(snap_minute_to_5(-2), 0);
        assert_eq!(snap_minute_to_5(1438), 1440);

        // Moving B (540..600) by +100 -> desired 640 overlaps C (660..720); nearest non-overlapping is 600..660.
        assert_eq!(
            compute_non_overlapping_move(&blocks, "b", 540, 600, 100),
            (600, 660)
        );
        // Resize start of B past A's end clamps to 540.
        assert_eq!(
            compute_non_overlapping_resize_start(&blocks, "b", 540, 600, -30),
            540
        );
        // Resize end of B past C's start clamps to 660.
        assert_eq!(
            compute_non_overlapping_resize_end(&blocks, "b", 540, 600, 90),
            660
        );
    }

    #[test]
    fn move_block_to_date_preserves_goal_and_sets_source_moved() {
        let src = DayBlock {
            meta: SyncMetadata {
                id: "b1".to_owned(),
                user_id: Some("u1".to_owned()),
                updated_at: 100,
                deleted_at: None,
                sync_state: SyncState::Synced,
            },
            date_key: "2026-12-28".to_owned(),
            source_mode_block_id: Some("mb1".to_owned()),
            goal_id: Some("g1".to_owned()),
            title: "Focus".to_owned(),
            category: BlockCategory::DeepWork,
            color: BlockColor::Slate,
            start_minute: 540,
            end_minute: 600,
            status: BlockStatus::Planned,
            actual_minutes: 0,
            moved_to_date: None,
            is_overtime: false,
            friction_tag: None,
            friction_note: String::new(),
        };
        let mut next_id = || "b2".to_owned();
        let plan = plan_move_block_to_date(
            &src,
            &MoveBlockParams {
                target_date_key: "2026-12-29",
                friction_tag: Some(FrictionTag::Interruption),
                friction_note: "meeting",
                now_ms: 250,
                target_start: None,
                target_end: None,
            },
            &mut next_id,
        );
        assert_eq!(plan.updated_source.status, BlockStatus::Moved);
        assert_eq!(
            plan.updated_source.moved_to_date.as_deref(),
            Some("2026-12-29")
        );
        assert_eq!(plan.updated_source.meta.sync_state, SyncState::Pending);
        assert_eq!(plan.created_target.meta.id, "b2");
        assert_eq!(plan.created_target.date_key, "2026-12-29");
        assert_eq!(plan.created_target.source_mode_block_id, None);
        assert_eq!(plan.created_target.goal_id.as_deref(), Some("g1"));
        assert_eq!(plan.created_target.color, BlockColor::Slate);
    }
}
