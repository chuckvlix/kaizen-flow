//! SMART Goals and Goal Areas use cases.

use std::collections::BTreeMap;

use kaizen_domain::{
    BlockStatus, DomainError, Goal, GoalArea, GoalTargetUnit, SyncMetadata, SyncState,
    block_duration_minutes, category_from_area_and_rest, move_id_to_target,
    normalize_optional_date_key,
};

use crate::error::AppError;
use crate::ports::{ClockPort, IdGeneratorPort, StorageOp, StoragePort, SyncRecord};
use crate::sync::monotonic_updated_at;
use crate::use_cases::{
    current_owner, load_block_templates, load_day_blocks, load_goal_areas, load_goals,
    load_mode_blocks, mark_guest_dirty_op, require_non_empty,
};

/// Cumulative lifetime effort recorded against a goal across non-deleted `Done`/`Partial` blocks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GoalLifetimeEffort {
    pub total_minutes: i32,
    pub total_sessions: usize,
}

/// Input for creating or updating a SMART goal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalInput<'a> {
    pub title: &'a str,
    pub area_id: &'a str,
    pub target_unit: GoalTargetUnit,
    pub weekly_target: i32,
    pub target_date: Option<&'a str>,
}

fn validate_weekly_target(unit: GoalTargetUnit, value: i32) -> Result<(), AppError> {
    let valid = match unit {
        GoalTargetUnit::Minutes => (1..=10_080).contains(&value),
        GoalTargetUnit::Sessions => (1..=7).contains(&value),
    };
    if !valid {
        return Err(DomainError::InvalidWeeklyTarget { unit, value }.into());
    }
    Ok(())
}

/// Lists active goal areas ordered by `(sort_order ASC, name ASC)`.
pub async fn list_goal_areas<S: StoragePort>(storage: &S) -> Result<Vec<GoalArea>, AppError> {
    let mut areas: Vec<GoalArea> = load_goal_areas(storage)
        .await?
        .into_iter()
        .filter(|a| a.meta.is_active())
        .collect();
    areas.sort_by(|a, b| {
        (
            a.sort_order,
            a.name.to_ascii_lowercase(),
            a.meta.id.as_str(),
        )
            .cmp(&(
                b.sort_order,
                b.name.to_ascii_lowercase(),
                b.meta.id.as_str(),
            ))
    });
    Ok(areas)
}

/// Creates a new goal area enforcing non-empty trimmed name and case-insensitive uniqueness.
pub async fn create_goal_area<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    name: &str,
) -> Result<GoalArea, AppError> {
    let trimmed = require_non_empty(name, "name")?;
    let existing = list_goal_areas(storage).await?;
    let lower = trimmed.to_ascii_lowercase();
    if existing
        .iter()
        .any(|a| a.name.to_ascii_lowercase() == lower)
    {
        return Err(DomainError::DuplicateArea(trimmed.to_owned()).into());
    }
    let next_sort = existing.iter().map(|a| a.sort_order).max().unwrap_or(-1) + 1;
    let owner = current_owner(storage).await?;
    let area = GoalArea {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
        name: trimmed.to_owned(),
        sort_order: next_sort,
    };
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::GoalArea(area.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(area)
}

/// Renames a goal area and atomically propagates denormalized `goals.area` and derived `mode_blocks.category`.
pub async fn update_goal_area<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    area_id: &str,
    name: &str,
) -> Result<GoalArea, AppError> {
    let trimmed = require_non_empty(name, "name")?;
    let areas = list_goal_areas(storage).await?;
    let mut area = areas
        .iter()
        .find(|a| a.meta.id == area_id)
        .cloned()
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal_area",
            id: area_id.to_owned(),
        })?;
    let lower = trimmed.to_ascii_lowercase();
    if areas
        .iter()
        .any(|a| a.meta.id != area_id && a.name.to_ascii_lowercase() == lower)
    {
        return Err(DomainError::DuplicateArea(trimmed.to_owned()).into());
    }

    let now_ms = clock.now_ms();
    let area_ts = monotonic_updated_at(now_ms, Some(area.meta.updated_at));
    area.name = trimmed.to_owned();
    area.meta.updated_at = area_ts;
    area.meta.sync_state = SyncState::Pending;

    let mut ops = vec![StorageOp::UpsertRecord(SyncRecord::GoalArea(area.clone()))];

    // Propagate denormalized area name to goals.
    for mut goal in load_goals(storage).await? {
        if goal.meta.is_active() && goal.area_id == area_id && goal.area != trimmed {
            goal.area = trimmed.to_owned();
            goal.meta.updated_at = monotonic_updated_at(now_ms, Some(goal.meta.updated_at));
            goal.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::Goal(goal)));
        }
    }

    // Recompute category on active mode_blocks linked to non-rest templates in this area.
    let target_cat = category_from_area_and_rest(trimmed, false);
    let non_rest_tpl_ids: Vec<String> = load_block_templates(storage)
        .await?
        .into_iter()
        .filter(|t| t.meta.is_active() && t.area_id == area_id && !t.is_rest)
        .map(|t| t.meta.id)
        .collect();
    if !non_rest_tpl_ids.is_empty() {
        for mut mb in load_mode_blocks(storage).await? {
            if mb.meta.is_active()
                && mb
                    .template_id
                    .as_deref()
                    .is_some_and(|tid| non_rest_tpl_ids.iter().any(|x| x == tid))
                && mb.category != target_cat
            {
                mb.category = target_cat;
                mb.meta.updated_at = monotonic_updated_at(now_ms, Some(mb.meta.updated_at));
                mb.meta.sync_state = SyncState::Pending;
                ops.push(StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)));
            }
        }
    }

    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await?;
    Ok(area)
}

/// Soft-deletes a goal area if no non-deleted goal (active or archived) or block template references it.
pub async fn delete_goal_area<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    area_id: &str,
) -> Result<(), AppError> {
    let mut area = load_goal_areas(storage)
        .await?
        .into_iter()
        .find(|a| a.meta.id == area_id && a.meta.is_active())
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal_area",
            id: area_id.to_owned(),
        })?;

    let goal_count = load_goals(storage)
        .await?
        .into_iter()
        .filter(|g| g.meta.is_active() && g.area_id == area_id)
        .count();
    let template_count = load_block_templates(storage)
        .await?
        .into_iter()
        .filter(|t| t.meta.is_active() && t.area_id == area_id)
        .count();
    if goal_count > 0 || template_count > 0 {
        return Err(DomainError::AreaInUse {
            goal_count,
            template_count,
        }
        .into());
    }

    let ts = monotonic_updated_at(clock.now_ms(), Some(area.meta.updated_at));
    area.meta.deleted_at = Some(ts);
    area.meta.updated_at = ts;
    area.meta.sync_state = SyncState::Pending;
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::GoalArea(area)),
            mark_guest_dirty_op(),
        ])
        .await
}

/// Lists active (non-deleted) goals ordered by `(sort_order ASC, updated_at ASC, id ASC)`.
pub async fn list_goals<S: StoragePort>(storage: &S) -> Result<Vec<Goal>, AppError> {
    let mut goals: Vec<Goal> = load_goals(storage)
        .await?
        .into_iter()
        .filter(|g| g.meta.is_active())
        .collect();
    goals.sort_by(|a, b| {
        (a.sort_order, a.meta.updated_at, a.meta.id.as_str()).cmp(&(
            b.sort_order,
            b.meta.updated_at,
            b.meta.id.as_str(),
        ))
    });
    Ok(goals)
}

/// Aggregates lifetime effort (`total_minutes`, `total_sessions`) per goal from `Done`/`Partial` blocks.
pub async fn get_goal_lifetime_efforts<S: StoragePort>(
    storage: &S,
) -> Result<BTreeMap<String, GoalLifetimeEffort>, AppError> {
    let mut map: BTreeMap<String, GoalLifetimeEffort> = BTreeMap::new();
    for block in load_day_blocks(storage).await? {
        if !block.meta.is_active() {
            continue;
        }
        let Some(goal_id) = block.goal_id else {
            continue;
        };
        match block.status {
            BlockStatus::Done => {
                let entry = map.entry(goal_id).or_default();
                entry.total_sessions += 1;
                entry.total_minutes += if block.actual_minutes > 0 {
                    block.actual_minutes
                } else {
                    block_duration_minutes(block.start_minute, block.end_minute)
                };
            }
            BlockStatus::Partial => {
                let entry = map.entry(goal_id).or_default();
                entry.total_minutes += block.actual_minutes.max(0);
            }
            BlockStatus::Planned | BlockStatus::Moved | BlockStatus::Skipped => {}
        }
    }
    Ok(map)
}

/// Creates a new SMART goal appending `max(sort_order) + 1`.
pub async fn create_goal<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    input: &GoalInput<'_>,
) -> Result<Goal, AppError> {
    let title = require_non_empty(input.title, "title")?;
    validate_weekly_target(input.target_unit, input.weekly_target)?;
    let target_date = normalize_optional_date_key(input.target_date)?;
    let area = list_goal_areas(storage)
        .await?
        .into_iter()
        .find(|a| a.meta.id == input.area_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal_area",
            id: input.area_id.to_owned(),
        })?;
    let next_sort = list_goals(storage)
        .await?
        .iter()
        .map(|g| g.sort_order)
        .max()
        .unwrap_or(-1)
        + 1;
    let owner = current_owner(storage).await?;

    let goal = Goal {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
        title: title.to_owned(),
        area_id: area.meta.id,
        area: area.name,
        target_unit: input.target_unit,
        weekly_target: input.weekly_target,
        target_date,
        completed_at: None,
        sort_order: next_sort,
        archived: false,
    };
    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Goal(goal.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(goal)
}

/// Updates an existing SMART goal.
pub async fn update_goal<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    goal_id: &str,
    input: &GoalInput<'_>,
) -> Result<Goal, AppError> {
    let title = require_non_empty(input.title, "title")?;
    validate_weekly_target(input.target_unit, input.weekly_target)?;
    let target_date = normalize_optional_date_key(input.target_date)?;
    let area = list_goal_areas(storage)
        .await?
        .into_iter()
        .find(|a| a.meta.id == input.area_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal_area",
            id: input.area_id.to_owned(),
        })?;
    let mut goal = list_goals(storage)
        .await?
        .into_iter()
        .find(|g| g.meta.id == goal_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal",
            id: goal_id.to_owned(),
        })?;

    goal.title = title.to_owned();
    goal.area_id = area.meta.id;
    goal.area = area.name;
    goal.target_unit = input.target_unit;
    goal.weekly_target = input.weekly_target;
    goal.target_date = target_date;
    goal.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(goal.meta.updated_at));
    goal.meta.sync_state = SyncState::Pending;

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Goal(goal.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(goal)
}

/// Toggles a goal's completion state (`completed_at`).
pub async fn set_goal_completed<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    goal_id: &str,
    completed: bool,
) -> Result<Goal, AppError> {
    let mut goal = list_goals(storage)
        .await?
        .into_iter()
        .find(|g| g.meta.id == goal_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal",
            id: goal_id.to_owned(),
        })?;
    let ts = monotonic_updated_at(clock.now_ms(), Some(goal.meta.updated_at));
    goal.completed_at = completed.then_some(ts);
    goal.meta.updated_at = ts;
    goal.meta.sync_state = SyncState::Pending;

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Goal(goal.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(goal)
}

/// Archives a goal without altering its other fields.
pub async fn archive_goal<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    goal_id: &str,
) -> Result<Goal, AppError> {
    let mut goal = list_goals(storage)
        .await?
        .into_iter()
        .find(|g| g.meta.id == goal_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal",
            id: goal_id.to_owned(),
        })?;
    goal.archived = true;
    goal.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(goal.meta.updated_at));
    goal.meta.sync_state = SyncState::Pending;

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::Goal(goal.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(goal)
}

/// Soft-deletes a goal and atomically unlinks `goal_id = None` across active `day_blocks`,
/// `mode_blocks`, and `block_templates` (preserving historical blocks and freeing its area).
pub async fn delete_goal<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    goal_id: &str,
) -> Result<(), AppError> {
    let mut goal = list_goals(storage)
        .await?
        .into_iter()
        .find(|g| g.meta.id == goal_id)
        .ok_or_else(|| DomainError::NotFound {
            entity: "goal",
            id: goal_id.to_owned(),
        })?;

    let now_ms = clock.now_ms();
    let mut ops = Vec::new();

    for mut b in load_day_blocks(storage).await? {
        if b.meta.is_active() && b.goal_id.as_deref() == Some(goal_id) {
            b.goal_id = None;
            b.meta.updated_at = monotonic_updated_at(now_ms, Some(b.meta.updated_at));
            b.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::DayBlock(b)));
        }
    }
    for mut mb in load_mode_blocks(storage).await? {
        if mb.meta.is_active() && mb.goal_id.as_deref() == Some(goal_id) {
            mb.goal_id = None;
            mb.meta.updated_at = monotonic_updated_at(now_ms, Some(mb.meta.updated_at));
            mb.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::ModeBlock(mb)));
        }
    }
    for mut tpl in load_block_templates(storage).await? {
        if tpl.meta.is_active() && tpl.goal_id.as_deref() == Some(goal_id) {
            tpl.goal_id = None;
            tpl.meta.updated_at = monotonic_updated_at(now_ms, Some(tpl.meta.updated_at));
            tpl.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::BlockTemplate(tpl)));
        }
    }

    let ts = monotonic_updated_at(now_ms, Some(goal.meta.updated_at));
    goal.meta.deleted_at = Some(ts);
    goal.meta.updated_at = ts;
    goal.meta.sync_state = SyncState::Pending;
    ops.push(StorageOp::UpsertRecord(SyncRecord::Goal(goal)));
    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await
}

/// Atomically reorders active (non-archived, incomplete) goals using `move_id_to_target`.
pub async fn reorder_goals<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    source_goal_id: &str,
    target_goal_id: &str,
) -> Result<(), AppError> {
    let active: Vec<Goal> = list_goals(storage)
        .await?
        .into_iter()
        .filter(|g| !g.archived && g.completed_at.is_none())
        .collect();
    let ordered_ids: Vec<String> = active.iter().map(|g| g.meta.id.clone()).collect();
    let next_ids = move_id_to_target(&ordered_ids, source_goal_id, target_goal_id);
    if next_ids == ordered_ids {
        return Ok(());
    }

    let now_ms = clock.now_ms();
    let mut by_id: BTreeMap<String, Goal> =
        active.into_iter().map(|g| (g.meta.id.clone(), g)).collect();
    let mut ops = Vec::new();
    for (idx, id) in next_ids.into_iter().enumerate() {
        if let Some(mut goal) = by_id.remove(&id)
            && goal.sort_order != idx as i32
        {
            goal.sort_order = idx as i32;
            goal.meta.updated_at = monotonic_updated_at(now_ms, Some(goal.meta.updated_at));
            goal.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::Goal(goal)));
        }
    }
    if !ops.is_empty() {
        ops.push(mark_guest_dirty_op());
        storage.apply_batch(ops).await?;
    }
    Ok(())
}
