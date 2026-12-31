//! Bidirectional PostgREST JSON codec matching Supabase Postgres v5 migrations.

use kaizen_app::{AppError, RemoteSyncRecord, SyncRecord};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, BlockTemplate, DayBlock, DayInstance, DayMode,
    FrictionTag, Goal, GoalArea, GoalTargetUnit, Habit, HabitLog, KaizenReview, ModeBlock,
    SyncMetadata, SyncState, SyncTable,
};
use serde_json::{Map, Value, json};

fn invalid(table: SyncTable, field: &str, detail: &str) -> AppError {
    AppError::Sync(format!(
        "invalid PostgREST payload for {}.{field}: {detail}",
        table.as_str()
    ))
}

fn req_str(obj: &Map<String, Value>, table: SyncTable, key: &str) -> Result<String, AppError> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| invalid(table, key, "expected string"))
}

fn opt_str(obj: &Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn opt_str_default(obj: &Map<String, Value>, key: &str) -> String {
    obj.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}

fn req_i64(obj: &Map<String, Value>, table: SyncTable, key: &str) -> Result<i64, AppError> {
    obj.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| invalid(table, key, "expected integer"))
}

fn opt_i64(obj: &Map<String, Value>, key: &str) -> Option<i64> {
    obj.get(key).and_then(Value::as_i64)
}

fn req_i32(obj: &Map<String, Value>, table: SyncTable, key: &str) -> Result<i32, AppError> {
    let v = req_i64(obj, table, key)?;
    i32::try_from(v).map_err(|_| invalid(table, key, "integer out of i32 range"))
}

fn opt_i32_default(obj: &Map<String, Value>, table: SyncTable, key: &str) -> Result<i32, AppError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(0),
        Some(v) => {
            let n = v
                .as_i64()
                .ok_or_else(|| invalid(table, key, "expected integer or null"))?;
            i32::try_from(n).map_err(|_| invalid(table, key, "integer out of i32 range"))
        }
    }
}

fn opt_bool_default(obj: &Map<String, Value>, key: &str) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn decode_meta(obj: &Map<String, Value>, table: SyncTable) -> Result<SyncMetadata, AppError> {
    Ok(SyncMetadata {
        id: req_str(obj, table, "id")?,
        user_id: opt_str(obj, "user_id"),
        updated_at: req_i64(obj, table, "updated_at")?,
        deleted_at: opt_i64(obj, "deleted_at"),
        sync_state: SyncState::Synced,
    })
}

/// Serializes a domain [`SyncRecord`] into a PostgREST JSON object matching Postgres v5 columns.
///
/// Explicitly omits local-only `sync_state`, server-managed `sync_seq`, and dropped `has_milestones`.
pub fn record_to_postgrest_json(record: &SyncRecord) -> Result<Value, AppError> {
    let value = match record {
        SyncRecord::GoalArea(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "name": r.name,
            "sort_order": r.sort_order,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::DayMode(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "name": r.name,
            "shutdown_minute": r.shutdown_minute,
            "weekdays": r.weekdays,
            "is_default": r.is_default,
            "sort_order": r.sort_order,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::Goal(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "title": r.title,
            "area_id": r.area_id,
            "area": r.area,
            "target_unit": r.target_unit.as_str(),
            "weekly_target": r.weekly_target,
            "target_date": r.target_date,
            "completed_at": r.completed_at,
            "sort_order": r.sort_order,
            "archived": r.archived,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::BlockTemplate(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "title": r.title,
            "area_id": r.area_id,
            "is_rest": r.is_rest,
            "goal_id": r.goal_id,
            "color": r.color.as_str(),
            "sort_order": r.sort_order,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::ModeBlock(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "mode_id": r.mode_id,
            "template_id": r.template_id,
            "title": r.title,
            "category": r.category.as_str(),
            "color": r.color.as_str(),
            "start_minute": r.start_minute,
            "end_minute": r.end_minute,
            "goal_id": r.goal_id,
            "sort_order": r.sort_order,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::DayInstance(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "date_key": r.date_key,
            "mode_id": r.mode_id,
            "shutdown_minute": r.shutdown_minute,
            "shutdown_completed_at": r.shutdown_completed_at,
            "reflection_note": r.reflection_note,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::DayBlock(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "date_key": r.date_key,
            "source_mode_block_id": r.source_mode_block_id,
            "goal_id": r.goal_id,
            "title": r.title,
            "category": r.category.as_str(),
            "color": r.color.as_str(),
            "start_minute": r.start_minute,
            "end_minute": r.end_minute,
            "status": r.status.as_str(),
            "actual_minutes": r.actual_minutes,
            "moved_to_date": r.moved_to_date,
            "is_overtime": r.is_overtime,
            "friction_tag": r.friction_tag.map(FrictionTag::as_str),
            "friction_note": r.friction_note,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::Habit(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "title": r.title,
            "weekly_target_days": r.weekly_target_days,
            "sort_order": r.sort_order,
            "archived": r.archived,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::HabitLog(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "habit_id": r.habit_id,
            "date_key": r.date_key,
            "completed": r.completed,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
        SyncRecord::KaizenReview(r) => json!({
            "id": r.meta.id,
            "user_id": r.meta.user_id,
            "week_start_key": r.week_start_key,
            "keep_note": r.keep_note,
            "adjust_note": r.adjust_note,
            "completed_at": r.completed_at,
            "updated_at": r.meta.updated_at,
            "deleted_at": r.meta.deleted_at,
        }),
    };
    Ok(value)
}

/// Decodes a PostgREST JSON object into a [`RemoteSyncRecord`] with `sync_state = Synced`.
pub fn postgrest_json_to_remote_record(
    table: SyncTable,
    value: &Value,
) -> Result<RemoteSyncRecord, AppError> {
    let obj = value
        .as_object()
        .ok_or_else(|| invalid(table, "<row>", "expected JSON object"))?;
    let sync_seq = req_i64(obj, table, "sync_seq")?;
    let meta = decode_meta(obj, table)?;

    let record = match table {
        SyncTable::GoalAreas => SyncRecord::GoalArea(GoalArea {
            meta,
            name: req_str(obj, table, "name")?,
            sort_order: opt_i32_default(obj, table, "sort_order")?,
        }),
        SyncTable::DayModes => {
            let weekdays = match obj.get("weekdays") {
                None | Some(Value::Null) => Vec::new(),
                Some(Value::Array(items)) => items
                    .iter()
                    .filter_map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
                    .collect(),
                Some(_) => return Err(invalid(table, "weekdays", "expected integer array")),
            };
            SyncRecord::DayMode(DayMode {
                meta,
                name: req_str(obj, table, "name")?,
                shutdown_minute: req_i32(obj, table, "shutdown_minute")?,
                weekdays,
                is_default: opt_bool_default(obj, "is_default"),
                sort_order: opt_i32_default(obj, table, "sort_order")?,
            })
        }
        SyncTable::Goals => SyncRecord::Goal(Goal {
            meta,
            title: req_str(obj, table, "title")?,
            area_id: req_str(obj, table, "area_id")?,
            area: opt_str_default(obj, "area"),
            target_unit: GoalTargetUnit::parse_or_minutes(&req_str(obj, table, "target_unit")?),
            weekly_target: req_i32(obj, table, "weekly_target")?,
            target_date: opt_str(obj, "target_date"),
            completed_at: opt_i64(obj, "completed_at"),
            sort_order: opt_i32_default(obj, table, "sort_order")?,
            archived: opt_bool_default(obj, "archived"),
        }),
        SyncTable::BlockTemplates => SyncRecord::BlockTemplate(BlockTemplate {
            meta,
            title: req_str(obj, table, "title")?,
            area_id: req_str(obj, table, "area_id")?,
            is_rest: opt_bool_default(obj, "is_rest"),
            goal_id: opt_str(obj, "goal_id"),
            color: BlockColor::normalize(opt_str(obj, "color").as_deref().unwrap_or("default")),
            sort_order: opt_i32_default(obj, table, "sort_order")?,
        }),
        SyncTable::ModeBlocks => SyncRecord::ModeBlock(ModeBlock {
            meta,
            mode_id: req_str(obj, table, "mode_id")?,
            template_id: opt_str(obj, "template_id"),
            title: req_str(obj, table, "title")?,
            category: BlockCategory::parse_or_custom(&req_str(obj, table, "category")?),
            color: BlockColor::normalize(opt_str(obj, "color").as_deref().unwrap_or("default")),
            start_minute: req_i32(obj, table, "start_minute")?,
            end_minute: req_i32(obj, table, "end_minute")?,
            goal_id: opt_str(obj, "goal_id"),
            sort_order: opt_i32_default(obj, table, "sort_order")?,
        }),
        SyncTable::DayInstances => SyncRecord::DayInstance(DayInstance {
            meta,
            date_key: req_str(obj, table, "date_key")?,
            mode_id: opt_str(obj, "mode_id"),
            shutdown_minute: req_i32(obj, table, "shutdown_minute")?,
            shutdown_completed_at: opt_i64(obj, "shutdown_completed_at"),
            reflection_note: opt_str_default(obj, "reflection_note"),
        }),
        SyncTable::DayBlocks => SyncRecord::DayBlock(DayBlock {
            meta,
            date_key: req_str(obj, table, "date_key")?,
            source_mode_block_id: opt_str(obj, "source_mode_block_id"),
            goal_id: opt_str(obj, "goal_id"),
            title: req_str(obj, table, "title")?,
            category: BlockCategory::parse_or_custom(&req_str(obj, table, "category")?),
            color: BlockColor::normalize(opt_str(obj, "color").as_deref().unwrap_or("default")),
            start_minute: req_i32(obj, table, "start_minute")?,
            end_minute: req_i32(obj, table, "end_minute")?,
            status: BlockStatus::from_str_opt(&req_str(obj, table, "status")?)
                .unwrap_or(BlockStatus::Planned),
            actual_minutes: opt_i32_default(obj, table, "actual_minutes")?,
            moved_to_date: opt_str(obj, "moved_to_date"),
            is_overtime: opt_bool_default(obj, "is_overtime"),
            friction_tag: opt_str(obj, "friction_tag")
                .as_deref()
                .and_then(FrictionTag::normalize),
            friction_note: opt_str_default(obj, "friction_note"),
        }),
        SyncTable::Habits => SyncRecord::Habit(Habit {
            meta,
            title: req_str(obj, table, "title")?,
            weekly_target_days: req_i32(obj, table, "weekly_target_days")?,
            sort_order: opt_i32_default(obj, table, "sort_order")?,
            archived: opt_bool_default(obj, "archived"),
        }),
        SyncTable::HabitLogs => SyncRecord::HabitLog(HabitLog {
            meta,
            habit_id: req_str(obj, table, "habit_id")?,
            date_key: req_str(obj, table, "date_key")?,
            completed: opt_bool_default(obj, "completed"),
        }),
        SyncTable::KaizenReviews => SyncRecord::KaizenReview(KaizenReview {
            meta,
            week_start_key: req_str(obj, table, "week_start_key")?,
            keep_note: opt_str_default(obj, "keep_note"),
            adjust_note: opt_str_default(obj, "adjust_note"),
            completed_at: opt_i64(obj, "completed_at"),
        }),
    };

    Ok(RemoteSyncRecord { sync_seq, record })
}
