//! Today view and daily execution use cases.

use kaizen_domain::{
    BlockColor, BlockStatus, DayBlock, DayInstance, DomainError, FrictionTag, Habit, HabitLog,
    MoveBlockParams, SyncMetadata, SyncState, TimeRangeBlock, block_duration_minutes,
    create_day_instance, find_overlapping_block, materialize_day_blocks, parse_date_key,
    plan_mode_switch, plan_move_block_to_date, select_mode_for_date,
};

use crate::error::AppError;
use crate::ports::{ClockPort, IdGeneratorPort, StorageOp, StoragePort, SyncRecord};
use crate::sync::monotonic_updated_at;
use crate::use_cases::{
    current_owner, load_day_blocks, load_day_instances, load_day_modes, load_habit_logs,
    load_habits, load_mode_blocks, mark_guest_dirty_op, require_non_empty, validate_time_range,
};

/// Complete daily execution slice returned by [`get_or_create_day_schedule`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaySchedule {
    pub instance: DayInstance,
    pub blocks: Vec<DayBlock>,
    pub habits: Vec<Habit>,
    pub habit_logs: Vec<HabitLog>,
}

/// Input for [`update_block_status`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateBlockStatusInput<'a> {
    pub block_id: &'a str,
    pub status: BlockStatus,
    pub actual_minutes: Option<i32>,
    pub friction_tag: Option<FrictionTag>,
    pub friction_note: &'a str,
    /// `None` leaves `goal_id` untouched; `Some(v)` sets or clears it.
    pub goal_id: Option<Option<&'a str>>,
}

/// Input for [`reschedule_block_time`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RescheduleBlockInput<'a> {
    pub block_id: &'a str,
    pub start_minute: i32,
    pub end_minute: i32,
    pub friction_tag: Option<FrictionTag>,
    pub friction_note: &'a str,
}

/// Input for [`move_block_to_date`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MoveBlockInput<'a> {
    pub block_id: &'a str,
    pub target_date_key: &'a str,
    pub friction_tag: Option<FrictionTag>,
    pub friction_note: &'a str,
    pub target_start: Option<i32>,
    pub target_end: Option<i32>,
}

/// Input for [`add_ad_hoc_block`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddAdHocBlockInput<'a> {
    pub date_key: &'a str,
    pub title: &'a str,
    pub category: kaizen_domain::BlockCategory,
    pub color: BlockColor,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<&'a str>,
    pub is_overtime: bool,
}

fn occupying_ranges(blocks: &[DayBlock], date_key: &str) -> Vec<TimeRangeBlock> {
    blocks
        .iter()
        .filter(|b| b.meta.is_active() && b.date_key == date_key && b.status.occupies_time())
        .map(TimeRangeBlock::from)
        .collect()
}

/// Lazily creates or revives a day's schedule without marking `guest_pristine = "0"`.
pub async fn get_or_create_day_schedule<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    date_key: &str,
) -> Result<DaySchedule, AppError> {
    parse_date_key(date_key)?;
    let owner = current_owner(storage).await?;
    let all_instances = load_day_instances(storage).await?;
    let mut all_blocks = load_day_blocks(storage).await?;

    let existing = all_instances.iter().find(|i| i.date_key == date_key);
    let instance = if let Some(inst) = existing
        && inst.meta.is_active()
    {
        inst.clone()
    } else {
        let now_ms = clock.now_ms();
        let modes = load_day_modes(storage).await?;
        let selected_mode = select_mode_for_date(&modes, date_key)?;
        let mode_blocks = match selected_mode {
            Some(m) => load_mode_blocks(storage)
                .await?
                .into_iter()
                .filter(|b| b.mode_id == m.meta.id)
                .collect::<Vec<_>>(),
            None => Vec::new(),
        };

        let mut next_id = || ids.next_id();
        let inst = if let Some(deleted) = existing {
            // Revive soft-deleted instance in place to satisfy UNIQUE(date_key).
            let mut revived = deleted.clone();
            revived.mode_id = selected_mode.map(|m| m.meta.id.clone());
            revived.shutdown_minute = selected_mode.map_or(1140, |m| m.shutdown_minute);
            revived.shutdown_completed_at = None;
            revived.reflection_note = String::new();
            revived.meta.user_id = revived.meta.user_id.or_else(|| owner.clone());
            revived.meta.deleted_at = None;
            revived.meta.updated_at = monotonic_updated_at(now_ms, Some(deleted.meta.updated_at));
            revived.meta.sync_state = SyncState::Pending;
            revived
        } else {
            create_day_instance(date_key, selected_mode, now_ms, &mut next_id, owner.clone())
        };

        let created = materialize_day_blocks(&mode_blocks, date_key, now_ms, &mut next_id, owner);
        let mut ops = vec![StorageOp::UpsertRecord(SyncRecord::DayInstance(
            inst.clone(),
        ))];
        for b in &created {
            ops.push(StorageOp::UpsertRecord(SyncRecord::DayBlock(b.clone())));
        }
        storage.apply_batch(ops).await?;
        all_blocks.extend(created);
        inst
    };

    let mut day_blocks: Vec<DayBlock> = all_blocks
        .into_iter()
        .filter(|b| b.meta.is_active() && b.date_key == date_key)
        .collect();
    day_blocks.sort_by(|a, b| {
        (a.start_minute, a.meta.id.as_str()).cmp(&(b.start_minute, b.meta.id.as_str()))
    });

    let mut habits: Vec<Habit> = load_habits(storage)
        .await?
        .into_iter()
        .filter(|h| h.meta.is_active() && !h.archived)
        .collect();
    habits.sort_by(|a, b| {
        (a.sort_order, a.meta.updated_at, a.meta.id.as_str()).cmp(&(
            b.sort_order,
            b.meta.updated_at,
            b.meta.id.as_str(),
        ))
    });

    let habit_logs: Vec<HabitLog> = load_habit_logs(storage)
        .await?
        .into_iter()
        .filter(|l| l.meta.is_active() && l.date_key == date_key)
        .collect();

    Ok(DaySchedule {
        instance,
        blocks: day_blocks,
        habits,
        habit_logs,
    })
}

/// Switches `date_key` to `mode_id`, preserving completed/partial/moved/skipped and ad-hoc blocks.
pub async fn switch_day_mode<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    date_key: &str,
    mode_id: &str,
) -> Result<DaySchedule, AppError> {
    let mut schedule = get_or_create_day_schedule(storage, clock, ids, date_key).await?;
    let modes = load_day_modes(storage).await?;
    let target_mode = modes
        .into_iter()
        .find(|m| m.meta.id == mode_id && m.meta.is_active())
        .ok_or_else(|| DomainError::NotFound {
            entity: "day_mode",
            id: mode_id.to_owned(),
        })?;
    let mode_blocks: Vec<_> = load_mode_blocks(storage)
        .await?
        .into_iter()
        .filter(|b| b.meta.is_active() && b.mode_id == target_mode.meta.id)
        .collect();
    let owner = current_owner(storage).await?;
    let now_ms = monotonic_updated_at(clock.now_ms(), Some(schedule.instance.meta.updated_at));
    let mut next_id = || ids.next_id();
    let plan = plan_mode_switch(
        &schedule.blocks,
        &mode_blocks,
        date_key,
        now_ms,
        &mut next_id,
        owner,
    );

    let mut ops = Vec::new();
    schedule.instance.mode_id = Some(target_mode.meta.id);
    schedule.instance.shutdown_minute = target_mode.shutdown_minute;
    schedule.instance.meta.updated_at = now_ms;
    schedule.instance.meta.sync_state = SyncState::Pending;
    ops.push(StorageOp::UpsertRecord(SyncRecord::DayInstance(
        schedule.instance,
    )));

    for del_id in &plan.deleted_block_ids {
        if let Some(mut existing) = schedule
            .blocks
            .iter()
            .find(|b| b.meta.id == *del_id)
            .cloned()
        {
            let ts = monotonic_updated_at(now_ms, Some(existing.meta.updated_at));
            existing.meta.deleted_at = Some(ts);
            existing.meta.updated_at = ts;
            existing.meta.sync_state = SyncState::Pending;
            ops.push(StorageOp::UpsertRecord(SyncRecord::DayBlock(existing)));
        }
    }
    for created in plan.created_blocks {
        ops.push(StorageOp::UpsertRecord(SyncRecord::DayBlock(created)));
    }
    ops.push(mark_guest_dirty_op());
    storage.apply_batch(ops).await?;

    get_or_create_day_schedule(storage, clock, ids, date_key).await
}

/// Updates a block's status, actual minutes, friction metadata, and optional linked goal.
pub async fn update_block_status<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    input: &UpdateBlockStatusInput<'_>,
) -> Result<DayBlock, AppError> {
    let all_blocks = load_day_blocks(storage).await?;
    let mut block = all_blocks
        .into_iter()
        .find(|b| b.meta.id == input.block_id && b.meta.is_active())
        .ok_or_else(|| DomainError::NotFound {
            entity: "day_block",
            id: input.block_id.to_owned(),
        })?;

    let planned = block_duration_minutes(block.start_minute, block.end_minute);
    let actual_minutes = match input.status {
        BlockStatus::Done => input.actual_minutes.unwrap_or(planned).max(0),
        BlockStatus::Partial => {
            let mins = input.actual_minutes.unwrap_or(0);
            if !(1..=1440).contains(&mins) {
                return Err(DomainError::InvalidActualMinutes(mins).into());
            }
            mins
        }
        BlockStatus::Planned | BlockStatus::Moved | BlockStatus::Skipped => 0,
    };

    block.status = input.status;
    block.actual_minutes = actual_minutes;
    if input.status != BlockStatus::Moved {
        block.moved_to_date = None;
    }
    if let Some(goal_update) = input.goal_id {
        block.goal_id = goal_update.map(str::to_owned);
    }
    block.friction_tag = input.friction_tag;
    block.friction_note = input.friction_note.to_owned();
    block.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(block.meta.updated_at));
    block.meta.sync_state = SyncState::Pending;

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::DayBlock(block.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(block)
}

/// Reschedules a block within its day after validating bounds and non-overlap.
pub async fn reschedule_block_time<S: StoragePort, K: ClockPort>(
    storage: &S,
    clock: &K,
    input: &RescheduleBlockInput<'_>,
) -> Result<DayBlock, AppError> {
    validate_time_range(input.start_minute, input.end_minute)?;
    let all_blocks = load_day_blocks(storage).await?;
    let mut block = all_blocks
        .iter()
        .find(|b| b.meta.id == input.block_id && b.meta.is_active())
        .cloned()
        .ok_or_else(|| DomainError::NotFound {
            entity: "day_block",
            id: input.block_id.to_owned(),
        })?;

    let ranges = occupying_ranges(&all_blocks, &block.date_key);
    if let Some(conflict) = find_overlapping_block(
        &ranges,
        input.start_minute,
        input.end_minute,
        Some(&block.meta.id),
    ) {
        return Err(DomainError::BlockOverlap {
            conflict_title: conflict.title.clone(),
            conflict_start_minute: conflict.start_minute,
            conflict_end_minute: conflict.end_minute,
        }
        .into());
    }

    block.start_minute = input.start_minute;
    block.end_minute = input.end_minute;
    if block.status == BlockStatus::Done {
        block.actual_minutes = block_duration_minutes(input.start_minute, input.end_minute);
    }
    block.friction_tag = input.friction_tag;
    block.friction_note = input.friction_note.to_owned();
    block.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(block.meta.updated_at));
    block.meta.sync_state = SyncState::Pending;

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::DayBlock(block.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(block)
}

/// Moves a block to another date, preventing same-day and third-day re-moves.
pub async fn move_block_to_date<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    input: &MoveBlockInput<'_>,
) -> Result<(DayBlock, Option<DayBlock>), AppError> {
    parse_date_key(input.target_date_key)?;
    let all_blocks = load_day_blocks(storage).await?;
    let mut source = all_blocks
        .into_iter()
        .find(|b| b.meta.id == input.block_id && b.meta.is_active())
        .ok_or_else(|| DomainError::NotFound {
            entity: "day_block",
            id: input.block_id.to_owned(),
        })?;

    if source.date_key == input.target_date_key {
        return Err(
            DomainError::InvalidMove("cannot move block to the same day".to_owned()).into(),
        );
    }

    if source.status == BlockStatus::Moved {
        if source.moved_to_date.as_deref() == Some(input.target_date_key) {
            source.friction_tag = input.friction_tag;
            source.friction_note = input.friction_note.to_owned();
            source.meta.updated_at =
                monotonic_updated_at(clock.now_ms(), Some(source.meta.updated_at));
            source.meta.sync_state = SyncState::Pending;
            storage
                .apply_batch(vec![
                    StorageOp::UpsertRecord(SyncRecord::DayBlock(source.clone())),
                    mark_guest_dirty_op(),
                ])
                .await?;
            return Ok((source, None));
        }
        return Err(
            DomainError::InvalidMove("block was already moved to another day".to_owned()).into(),
        );
    }

    // Lazily ensure target day exists before checking target overlaps.
    let target_schedule =
        get_or_create_day_schedule(storage, clock, ids, input.target_date_key).await?;
    let now_ms = monotonic_updated_at(clock.now_ms(), Some(source.meta.updated_at));
    let mut next_id = || ids.next_id();
    let plan = plan_move_block_to_date(
        &source,
        &MoveBlockParams {
            target_date_key: input.target_date_key,
            friction_tag: input.friction_tag,
            friction_note: input.friction_note,
            now_ms,
            target_start: input.target_start,
            target_end: input.target_end,
        },
        &mut next_id,
    );
    validate_time_range(
        plan.created_target.start_minute,
        plan.created_target.end_minute,
    )?;

    let target_ranges = occupying_ranges(&target_schedule.blocks, input.target_date_key);
    if let Some(conflict) = find_overlapping_block(
        &target_ranges,
        plan.created_target.start_minute,
        plan.created_target.end_minute,
        None,
    ) {
        return Err(DomainError::BlockOverlap {
            conflict_title: conflict.title.clone(),
            conflict_start_minute: conflict.start_minute,
            conflict_end_minute: conflict.end_minute,
        }
        .into());
    }

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::DayBlock(plan.updated_source.clone())),
            StorageOp::UpsertRecord(SyncRecord::DayBlock(plan.created_target.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;

    Ok((plan.updated_source, Some(plan.created_target)))
}

/// Inserts an ad-hoc block into `input.date_key` after overlap validation.
pub async fn add_ad_hoc_block<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    input: &AddAdHocBlockInput<'_>,
) -> Result<DayBlock, AppError> {
    let title = require_non_empty(input.title, "title")?;
    validate_time_range(input.start_minute, input.end_minute)?;
    let schedule = get_or_create_day_schedule(storage, clock, ids, input.date_key).await?;
    let ranges = occupying_ranges(&schedule.blocks, input.date_key);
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

    let owner = current_owner(storage).await?;
    let block = DayBlock {
        meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
        date_key: input.date_key.to_owned(),
        source_mode_block_id: None,
        goal_id: input.goal_id.map(str::to_owned),
        title: title.to_owned(),
        category: input.category,
        color: input.color,
        start_minute: input.start_minute,
        end_minute: input.end_minute,
        status: BlockStatus::Planned,
        actual_minutes: 0,
        moved_to_date: None,
        is_overtime: input.is_overtime,
        friction_tag: None,
        friction_note: String::new(),
    };

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::DayBlock(block.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(block)
}

/// Marks soft shutdown completed for `date_key`.
pub async fn complete_day_shutdown<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    date_key: &str,
) -> Result<DayInstance, AppError> {
    let mut schedule = get_or_create_day_schedule(storage, clock, ids, date_key).await?;
    let now_ms = monotonic_updated_at(clock.now_ms(), Some(schedule.instance.meta.updated_at));
    schedule.instance.shutdown_completed_at = Some(now_ms);
    schedule.instance.meta.updated_at = now_ms;
    schedule.instance.meta.sync_state = SyncState::Pending;

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::DayInstance(schedule.instance.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(schedule.instance)
}

/// Toggles a habit log for `(habit_id, date_key)`, reviving any soft-deleted row in place.
pub async fn toggle_habit_log<S: StoragePort, K: ClockPort, I: IdGeneratorPort>(
    storage: &S,
    clock: &K,
    ids: &I,
    habit_id: &str,
    date_key: &str,
    completed: bool,
) -> Result<HabitLog, AppError> {
    parse_date_key(date_key)?;
    let owner = current_owner(storage).await?;
    let all_logs = load_habit_logs(storage).await?;
    let existing = all_logs
        .into_iter()
        .find(|l| l.habit_id == habit_id && l.date_key == date_key);

    let log = if let Some(mut row) = existing {
        row.completed = completed;
        row.meta.deleted_at = None;
        row.meta.user_id = row.meta.user_id.or(owner);
        row.meta.updated_at = monotonic_updated_at(clock.now_ms(), Some(row.meta.updated_at));
        row.meta.sync_state = SyncState::Pending;
        row
    } else {
        HabitLog {
            meta: SyncMetadata::new_pending(ids.next_id(), owner, clock.now_ms()),
            habit_id: habit_id.to_owned(),
            date_key: date_key.to_owned(),
            completed,
        }
    };

    storage
        .apply_batch(vec![
            StorageOp::UpsertRecord(SyncRecord::HabitLog(log.clone())),
            mark_guest_dirty_op(),
        ])
        .await?;
    Ok(log)
}
