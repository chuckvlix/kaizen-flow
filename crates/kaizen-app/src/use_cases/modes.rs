//! Day Modes, Block Templates, Mode Blocks, and Habits use cases.

use std::collections::BTreeMap;

use kaizen_domain::{
    BlockCategory, BlockColor, BlockTemplate, DayMode, DomainError, Habit, ModeBlock, SyncMetadata,
    SyncState, TimeRangeBlock, category_from_area_and_rest, find_overlapping_block,
    move_id_to_target,
};

use crate::error::AppError;
use crate::ports::{ClockPort, IdGeneratorPort, StorageOp, StoragePort, SyncRecord};
use crate::sync::monotonic_updated_at;
use crate::use_cases::{
    current_owner, load_block_templates, load_day_modes, load_goal_areas, load_habits,
    load_mode_blocks, mark_guest_dirty_op, require_non_empty, validate_time_range,
};

/// Input for creating or updating a [`DayMode`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayModeInput<'a> {
    pub name: &'a str,
    pub shutdown_minute: i32,
    pub weekdays: Vec<u8>,
}

/// Input for creating or updating a [`BlockTemplate`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockTemplateInput<'a> {
    pub title: &'a str,
    pub area_id: &'a str,
    pub is_rest: bool,
    pub goal_id: Option<&'a str>,
    pub color: BlockColor,
}

/// Input for adding a [`ModeBlock`] to a [`DayMode`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddModeBlockInput<'a> {
    pub mode_id: &'a str,
    pub template_id: Option<&'a str>,
    pub title: &'a str,
    pub category: BlockCategory,
    pub color: BlockColor,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<&'a str>,
}

/// Input for updating a [`ModeBlock`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateModeBlockInput<'a> {
    pub block_id: &'a str,
    pub title: &'a str,
    pub category: BlockCategory,
    pub color: BlockColor,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<&'a str>,
}

fn validate_shutdown(minute: i32) -> Result<(), AppError> {
    if !(0..1440).contains(&minute) {
        return Err(DomainError::InvalidShutdownMinute(minute).into());
    }
    Ok(())
}

fn normalize_weekdays(mut weekdays: Vec<u8>) -> Vec<u8> {
    weekdays.retain(|&d| d <= 6);
    weekdays.sort_unstable();
    weekdays.dedup();
    weekdays
}

/// Lists active day modes ordered by `(sort_order ASC, id ASC)`.
pub async fn list_day_modes<S: StoragePort>(storage: &S) -> Result<Vec<DayMode>, AppError> {
    let mut modes: Vec<DayMode> = load_day_modes(storage)
        .await?
        .into_iter()
        .filter(|m| m.meta.is_active())
        .collect();
    modes.sort_by(|a, b| {
        (a.sort_order, a.meta.id.as_str()).cmp(&(b.sort_order, b.meta.id.as_str()))
    });
    Ok(modes)
}

/// Creates a day mode and clears overlapping weekdays from other active modes atomically.
pub async fn create_day_mode<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    input: &DayModeInput<'_>,
) -> Result<DayMode, AppError> {
    let name = require_non_empty(input.name, "name")?;
    validate_shutdown(input.shutdown_minute)?;
    let weekdays = normalize_weekdays(input.weekdays.clone());

    let existing = list_day_modes(storage).await?;
    let next_sort = existing.iter().map(|m| m.sort_order).max().unwrap_or(-1) + 1;
    let now_ms = clock.now_ms();
    let owner = current_owner(storage).await?;

    let mut ops = Vec::new();
    for mut other in existing {
        let before_len = other.weekdays.len();
        other.weekdays.retain(|d| !weekdays.contains(d));
        if other.weekdays.len() != before_len {
            other.meta.updated_at = monotonic_updated_at(now_ms, Some(other.meta.updated_at));
            other.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(other)));
        }
    }

    let mode = DayMode {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, now_ms),
        name: name.to_owned(),
        shutdown_minute: input.shutdown_minute,
        weekdays,
        is_default: false,
        sort_order: next_sort,
    };
    ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(mode.clone())));
    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await?;
    Ok(mode)
}

/// Updates a day mode and clears overlapping weekdays from other active modes atomically.
pub async fn update_day_mode<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    mode_id: &str,
    input: &DayModeInput<'_>,
) -> Result<DayMode, AppError> {
    let name = require_non_empty(input.name, "name")?;
    validate_shutdown(input.shutdown_minute)?;
    let weekdays = normalize_weekdays(input.weekdays.clone());

    let existing = list_day_modes(storage).await?;
    let mut mode = existing
        .iter()
        .find(|m| m.meta.id == mode_id)
        .cloned()
        .ok_or_else(|| DomainError::NotFound {
            entity: "day_mode",
            id: mode_id.to_owned(),
        })?;
    let now_ms = clock.now_ms();

    let mut ops = Vec::new();
    for mut other in existing {
        if other.meta.id == mode_id {
            continue;
        }
        let before_len = other.weekdays.len();
        other.weekdays.retain(|d| !weekdays.contains(d));
        if other.weekdays.len() != before_len {
            other.meta.updated_at = monotonic_updated_at(now_ms, Some(other.meta.updated_at));
            other.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(other)));
        }
    }

    mode.name = name.to_owned();
    mode.shutdown_minute = input.shutdown_minute;
    mode.weekdays = weekdays;
    mode.meta.updated_at = monotonic_updated_at(now_ms, Some(mode.meta.updated_at));
    mode.meta.sync_state = SyncState::Pending;
    ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(mode.clone())));
    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await?;
    Ok(mode)
}

/// Soft-deletes a day mode and its mode blocks; promotes first remaining mode if it was default.
pub async fn delete_day_mode<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    mode_id: &str,
) -> Result<(), AppError> {
    let modes = list_day_modes(storage).await?;
    if modes.len() <= 1 {
        return Err(DomainError::LastMode.into());
    }
    let mut target = modes
        .iter()
        .find(|m| m.meta.id == mode_id)
        .cloned()
        .ok_or_else(|| DomainError::NotFound {
            entity: "day_mode",
            id: mode_id.to_owned(),
        })?;
    let now_ms = clock.now_ms();
    let mut ops = Vec::new();

    for mut mb in load_mode_blocks(storage).await? {
        if mb.meta.is_active() && mb.mode_id == mode_id {
            let ts = monotonic_updated_at(now_ms, Some(mb.meta.updated_at));
            mb.meta.deleted_at = Some(ts);
            mb.meta.updated_at = ts;
            mb.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)));
        }
    }

    let was_default = target.is_default;
    let ts = monotonic_updated_at(now_ms, Some(target.meta.updated_at));
    target.is_default = false;
    target.meta.deleted_at = Some(ts);
    target.meta.updated_at = ts;
    target.meta.sync_state = SyncState::Pending;
    ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(target)));

    if was_default && let Some(mut next_default) = modes.into_iter().find(|m| m.meta.id != mode_id)
    {
        next_default.is_default = true;
        next_default.meta.updated_at =
            monotonic_updated_at(now_ms, Some(next_default.meta.updated_at));
        next_default.meta.sync_state = SyncState::Pending;
        ops.push(StorageOp::UpsertRecord(SyncRecord::DayMode(next_default)));
    }

    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await
}

/// Lists active block templates ordered by `(sort_order ASC, title ASC)`.
pub async fn list_block_templates<S: StoragePort>(
    storage: &S,
) -> Result<Vec<BlockTemplate>, AppError> {
    let mut tpls: Vec<BlockTemplate> = load_block_templates(storage)
        .await?
        .into_iter()
        .filter(|t| t.meta.is_active())
        .collect();
    tpls.sort_by(|a, b| {
        (
            a.sort_order,
            a.title.to_ascii_lowercase(),
            a.meta.id.as_str(),
        )
            .cmp(&(
                b.sort_order,
                b.title.to_ascii_lowercase(),
                b.meta.id.as_str(),
            ))
    });
    Ok(tpls)
}

/// Creates a reusable block template.
pub async fn create_block_template<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    input: &BlockTemplateInput<'_>,
) -> Result<BlockTemplate, AppError> {
    let title = require_non_empty(input.title, "title")?;
    let area_exists = load_goal_areas(storage)
        .await?
        .iter()
        .any(|a| a.meta.is_active() && a.meta.id == input.area_id);
    if !area_exists {
        return Err(DomainError::NotFound {
            entity: "goal_area",
            id: input.area_id.to_owned(),
        }
        .into());
    }

    let next_sort = list_block_templates(storage)
        .await?
        .iter()
        .map(|t| t.sort_order)
        .max()
        .unwrap_or(-1)
        + 1;
    let owner = current_owner(storage).await?;
    let tpl = BlockTemplate {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
        title: title.to_owned(),
        area_id: input.area_id.to_owned(),
        is_rest: input.is_rest,
        goal_id: input.goal_id.map(str::to_owned),
        color: input.color,
        sort_order: next_sort,
    };
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::BlockTemplate(tpl.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(tpl)
}

/// Updates a block template and propagates `title`/`category`/`goal_id`/`color` to active `mode_blocks`
/// (never altering historical `day_blocks`).
pub async fn update_block_template<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    template_id: &str,
    input: &BlockTemplateInput<'_>,
) -> Result<BlockTemplate, AppError> {
    let title = require_non_empty(input.title, "title")?;
    let area = load_goal_areas(storage)
        .await?
        .into_iter()
        .find(|a| a.meta.is_active() && a.meta.id == input.area_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal_area",
            id: input.area_id.to_owned(),
        })?;
    let mut tpl = list_block_templates(storage)
        .await?
        .into_iter()
        .find(|t| t.meta.id == template_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "block_template",
            id: template_id.to_owned(),
        })?;

    let now_ms = clock.now_ms();
    tpl.title = title.to_owned();
    tpl.area_id = area.meta.id;
    tpl.is_rest = input.is_rest;
    tpl.goal_id = input.goal_id.map(str::to_owned);
    tpl.color = input.color;
    tpl.meta.updated_at = monotonic_updated_at(now_ms, Some(tpl.meta.updated_at));
    tpl.meta.sync_state = SyncState::Pending;

    let derived_cat = category_from_area_and_rest(&area.name, input.is_rest);
    let mut ops = vec![StorageOp::UpsertRecord(SyncRecord::BlockTemplate(
        tpl.clone(),
    ))];
    for mut mb in load_mode_blocks(storage).await? {
        if mb.meta.is_active() && mb.template_id.as_deref() == Some(template_id) {
            mb.title = tpl.title.clone();
            mb.category = derived_cat;
            mb.goal_id = tpl.goal_id.clone();
            mb.color = tpl.color;
            mb.meta.updated_at = monotonic_updated_at(now_ms, Some(mb.meta.updated_at));
            mb.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)));
        }
    }
    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await?;
    Ok(tpl)
}

/// Soft-deletes a block template if no active `mode_blocks` reference it.
pub async fn delete_block_template<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    template_id: &str,
) -> Result<(), AppError> {
    let mut tpl = list_block_templates(storage)
        .await?
        .into_iter()
        .find(|t| t.meta.id == template_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "block_template",
            id: template_id.to_owned(),
        })?;
    let block_count = load_mode_blocks(storage)
        .await?
        .into_iter()
        .filter(|mb| mb.meta.is_active() && mb.template_id.as_deref() == Some(template_id))
        .count();
    if block_count > 0 {
        return Err(DomainError::TemplateInUse { block_count }.into());
    }
    let ts = monotonic_updated_at(clock.now_ms(), Some(tpl.meta.updated_at));
    tpl.meta.deleted_at = Some(ts);
    tpl.meta.updated_at = ts;
    tpl.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::BlockTemplate(tpl)),
            mark_guest_dirty_op(),
        ])
        .await
}

/// Lists active mode blocks for `mode_id` ordered by `(start_minute ASC, sort_order ASC)`.
pub async fn list_mode_blocks<S: StoragePort>(
    storage: &S,
    mode_id: &str,
) -> Result<Vec<ModeBlock>, AppError> {
    let mut blocks: Vec<ModeBlock> = load_mode_blocks(storage)
        .await?
        .into_iter()
        .filter(|b| b.meta.is_active() && b.mode_id == mode_id)
        .collect();
    blocks.sort_by(|a, b| {
        (a.start_minute, a.sort_order, a.meta.id.as_str()).cmp(&(
            b.start_minute,
            b.sort_order,
            b.meta.id.as_str(),
        ))
    });
    Ok(blocks)
}

/// Adds a block to a day mode. When `template_id` is supplied, derives title/category/color
/// from the template + area and forces `goal_id = None`.
pub async fn add_mode_block<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    input: &AddModeBlockInput<'_>,
) -> Result<ModeBlock, AppError> {
    validate_time_range(input.start_minute, input.end_minute)?;
    let mode_blocks = list_mode_blocks(storage, input.mode_id).await?;
    let ranges: Vec<TimeRangeBlock> = mode_blocks.iter().map(TimeRangeBlock::from).collect();
    if let Some(conflict) =
        find_overlapping_block(&ranges, input.start_minute, input.end_minute, None)
    {
        return Err(DomainError::BlockOverlap {
            conflict_title: conflict.title.clone(),
            conflict_start_minute: conflict.start_minute,
            conflict_end_minute: conflict.end_minute,
        }
        .into());
    }

    let (title, category, color, goal_id) = if let Some(tid) = input.template_id {
        let tpl = list_block_templates(storage)
            .await?
            .into_iter()
            .find(|t| t.meta.id == tid)
            .ok_or_else(|| DomainError::NotFound {
                entity: "block_template",
                id: tid.to_owned(),
            })?;
        let area = load_goal_areas(storage)
            .await?
            .into_iter()
            .find(|a| a.meta.is_active() && a.meta.id == tpl.area_id)
            .ok_or_else(|| DomainError::NotFound {
                entity: "goal_area",
                id: tpl.area_id.clone(),
            })?;
        (
            tpl.title,
            category_from_area_and_rest(&area.name, tpl.is_rest),
            tpl.color,
            None,
        )
    } else {
        (
            require_non_empty(input.title, "title")?.to_owned(),
            input.category,
            input.color,
            input.goal_id.map(str::to_owned),
        )
    };

    let next_sort = mode_blocks.iter().map(|b| b.sort_order).max().unwrap_or(-1) + 1;
    let owner = current_owner(storage).await?;
    let mb = ModeBlock {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
        mode_id: input.mode_id.to_owned(),
        template_id: input.template_id.map(str::to_owned),
        title,
        category,
        color,
        start_minute: input.start_minute,
        end_minute: input.end_minute,
        goal_id,
        sort_order: next_sort,
    };
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(mb)
}

/// Updates only the time range of a mode block after overlap validation.
pub async fn update_mode_block_time<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    block_id: &str,
    start_minute: i32,
    end_minute: i32,
) -> Result<ModeBlock, AppError> {
    validate_time_range(start_minute, end_minute)?;
    let all = load_mode_blocks(storage).await?;
    let mut mb = all
        .iter()
        .find(|b| b.meta.id == block_id && b.meta.is_active())
        .cloned()
        .ok_or_else(|| DomainError::NotFound {
            entity: "mode_block",
            id: block_id.to_owned(),
        })?;
    let ranges: Vec<TimeRangeBlock> = all
        .iter()
        .filter(|b| b.meta.is_active() && b.mode_id == mb.mode_id)
        .map(TimeRangeBlock::from)
        .collect();
    if let Some(conflict) =
        find_overlapping_block(&ranges, start_minute, end_minute, Some(&mb.meta.id))
    {
        return Err(DomainError::BlockOverlap {
            conflict_title: conflict.title.clone(),
            conflict_start_minute: conflict.start_minute,
            conflict_end_minute: conflict.end_minute,
        }
        .into());
    }

    mb.start_minute = start_minute;
    mb.end_minute = end_minute;
    mb.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(mb.meta.updated_at));
    mb.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(mb)
}

/// Updates fields and time range of a mode block after overlap validation.
pub async fn update_mode_block<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    input: &UpdateModeBlockInput<'_>,
) -> Result<ModeBlock, AppError> {
    let title = require_non_empty(input.title, "title")?;
    validate_time_range(input.start_minute, input.end_minute)?;
    let all = load_mode_blocks(storage).await?;
    let mut mb = all
        .iter()
        .find(|b| b.meta.id == input.block_id && b.meta.is_active())
        .cloned()
        .ok_or_else(|| DomainError::NotFound {
            entity: "mode_block",
            id: input.block_id.to_owned(),
        })?;
    let ranges: Vec<TimeRangeBlock> = all
        .iter()
        .filter(|b| b.meta.is_active() && b.mode_id == mb.mode_id)
        .map(TimeRangeBlock::from)
        .collect();
    if let Some(conflict) = find_overlapping_block(
        &ranges,
        input.start_minute,
        input.end_minute,
        Some(&mb.meta.id),
    ) {
        return Err(DomainError::BlockOverlap {
            conflict_title: conflict.title.clone(),
            conflict_start_minute: conflict.start_minute,
            conflict_end_minute: conflict.end_minute,
        }
        .into());
    }

    mb.title = title.to_owned();
    mb.category = input.category;
    mb.color = input.color;
    mb.start_minute = input.start_minute;
    mb.end_minute = input.end_minute;
    mb.goal_id = input.goal_id.map(str::to_owned);
    mb.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(mb.meta.updated_at));
    mb.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(mb)
}

/// Soft-deletes a mode block without modifying existing `day_blocks`.
pub async fn delete_mode_block<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    block_id: &str,
) -> Result<(), AppError> {
    let mut mb = load_mode_blocks(storage)
        .await?
        .into_iter()
        .find(|b| b.meta.id == block_id && b.meta.is_active())
        .ok_or_else(|| DomainError::NotFound {
            entity: "mode_block",
            id: block_id.to_owned(),
        })?;
    let ts = monotonic_updated_at(clock.now_ms(), Some(mb.meta.updated_at));
    mb.meta.deleted_at = Some(ts);
    mb.meta.updated_at = ts;
    mb.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)),
            mark_guest_dirty_op(),
        ])
        .await
}

/// Lists active (non-deleted) habits ordered by `(sort_order ASC, updated_at ASC, id ASC)`.
pub async fn list_habits<S: StoragePort>(storage: &S) -> Result<Vec<Habit>, AppError> {
    let mut habits: Vec<Habit> = load_habits(storage)
        .await?
        .into_iter()
        .filter(|h| h.meta.is_active())
        .collect();
    habits.sort_by(|a, b| {
        (a.sort_order, a.meta.updated_at, a.meta.id.as_str()).cmp(&(
            b.sort_order,
            b.meta.updated_at,
            b.meta.id.as_str(),
        ))
    });
    Ok(habits)
}

/// Creates a new habit clamping `weekly_target_days` to `1..=7`.
pub async fn create_habit<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    title: &str,
    weekly_target_days: i32,
) -> Result<Habit, AppError> {
    let clean = require_non_empty(title, "title")?;
    let next_sort = list_habits(storage)
        .await?
        .iter()
        .map(|h| h.sort_order)
        .max()
        .unwrap_or(-1)
        + 1;
    let owner = current_owner(storage).await?;
    let habit = Habit {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
        title: clean.to_owned(),
        weekly_target_days: weekly_target_days.clamp(1, 7),
        sort_order: next_sort,
        archived: false,
    };
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Habit(habit.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(habit)
}

/// Updates an existing habit clamping `weekly_target_days` to `1..=7`.
pub async fn update_habit<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    habit_id: &str,
    title: &str,
    weekly_target_days: i32,
) -> Result<Habit, AppError> {
    let clean = require_non_empty(title, "title")?;
    let mut habit = list_habits(storage)
        .await?
        .into_iter()
        .find(|h| h.meta.id == habit_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "habit",
            id: habit_id.to_owned(),
        })?;
    habit.title = clean.to_owned();
    habit.weekly_target_days = weekly_target_days.clamp(1, 7);
    habit.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(habit.meta.updated_at));
    habit.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Habit(habit.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(habit)
}

/// Archives a habit while preserving historical `habit_logs`.
pub async fn archive_habit<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    habit_id: &str,
) -> Result<Habit, AppError> {
    let mut habit = list_habits(storage)
        .await?
        .into_iter()
        .find(|h| h.meta.id == habit_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "habit",
            id: habit_id.to_owned(),
        })?;
    habit.archived = true;
    habit.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(habit.meta.updated_at));
    habit.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Habit(habit.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(habit)
}

/// Atomically reorders active (non-archived) habits using `move_id_to_target`.
pub async fn reorder_habits<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    source_habit_id: &str,
    target_habit_id: &str,
) -> Result<(), AppError> {
    let active: Vec<Habit> = list_habits(storage)
        .await?
        .into_iter()
        .filter(|h| !h.archived)
        .collect();
    let ordered_ids: Vec<String> = active.iter().map(|h| h.meta.id.clone()).collect();
    let next_ids = move_id_to_target(&ordered_ids, source_habit_id, target_habit_id);
    if next_ids == ordered_ids {
        return Ok(());
    }

    let now_ms = clock.now_ms();
    let mut by_id: BTreeMap<String, Habit> =
        active.into_iter().map(|h| (h.meta.id.clone(), h)).collect();
    let mut ops = Vec::new();
    for (idx, id) in next_ids.into_iter().enumerate() {
        if let Some(mut habit) = by_id.remove(&id)
            && habit.sort_order != idx as i32
        {
            habit.sort_order = idx as i32;
            habit.meta.updated_at = monotonic_updated_at(now_ms, Some(habit.meta.updated_at));
            habit.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::Habit(habit)));
        }
    }
    if !ops.is_empty() {
        ops.push(mark_guest_dirty_op());
        storage.apply_batch(ops).await?;
    }
    Ok(())
}
