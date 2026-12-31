//! Native SQLite `StoragePort` implementation backed by `rusqlite`.

use std::path::Path;
use std::sync::{Arc, Mutex};

use kaizen_app::{AppError, StorageOp, StoragePort, SyncRecord};
use kaizen_domain::{
    BlockCategory, BlockColor, BlockStatus, BlockTemplate, DayBlock, DayInstance, DayMode,
    FrictionTag, Goal, GoalArea, GoalTargetUnit, Habit, HabitLog, KaizenReview, ModeBlock,
    SyncMetadata, SyncState, SyncTable,
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

use crate::schema;

fn map_sql_err(err: rusqlite::Error) -> AppError {
    AppError::Storage(err.to_string())
}

fn parse_sync_state(raw: &str) -> SyncState {
    if raw == "synced" {
        SyncState::Synced
    } else {
        SyncState::Pending
    }
}

fn decode_weekdays(raw: &str) -> Result<Vec<u8>, AppError> {
    let parsed: Vec<u8> = serde_json::from_str(raw)
        .map_err(|e| AppError::Storage(format!("invalid weekdays_json '{raw}': {e}")))?;
    Ok(parsed)
}

fn decode_meta(row: &Row<'_>, offset: usize) -> rusqlite::Result<SyncMetadata> {
    let sync_state_str: String = row.get(offset + 4)?;
    Ok(SyncMetadata {
        id: row.get(offset)?,
        user_id: row.get(offset + 1)?,
        updated_at: row.get(offset + 2)?,
        deleted_at: row.get(offset + 3)?,
        sync_state: parse_sync_state(&sync_state_str),
    })
}

fn build_select_sql(table: SyncTable, pending_only: bool, deleted_only: Option<bool>) -> String {
    let cols = match table {
        SyncTable::GoalAreas => "id, user_id, updated_at, deleted_at, sync_state, name, sort_order",
        SyncTable::DayModes => {
            "id, user_id, updated_at, deleted_at, sync_state, name, shutdown_minute, weekdays_json, is_default, sort_order"
        }
        SyncTable::Goals => {
            "id, user_id, updated_at, deleted_at, sync_state, title, area_id, area, target_unit, weekly_target, target_date, completed_at, sort_order, archived"
        }
        SyncTable::BlockTemplates => {
            "id, user_id, updated_at, deleted_at, sync_state, title, area_id, is_rest, goal_id, color, sort_order"
        }
        SyncTable::ModeBlocks => {
            "id, user_id, updated_at, deleted_at, sync_state, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order"
        }
        SyncTable::DayInstances => {
            "id, user_id, updated_at, deleted_at, sync_state, date_key, mode_id, shutdown_minute, shutdown_completed_at, reflection_note"
        }
        SyncTable::DayBlocks => {
            "id, user_id, updated_at, deleted_at, sync_state, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute, status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note"
        }
        SyncTable::Habits => {
            "id, user_id, updated_at, deleted_at, sync_state, title, weekly_target_days, sort_order, archived"
        }
        SyncTable::HabitLogs => {
            "id, user_id, updated_at, deleted_at, sync_state, habit_id, date_key, completed"
        }
        SyncTable::KaizenReviews => {
            "id, user_id, updated_at, deleted_at, sync_state, week_start_key, keep_note, adjust_note, completed_at"
        }
    };

    let mut clauses = Vec::new();
    if pending_only {
        clauses.push("sync_state = 'pending'");
    }
    match deleted_only {
        Some(true) => clauses.push("deleted_at IS NOT NULL"),
        Some(false) => clauses.push("deleted_at IS NULL"),
        None => {}
    }

    if clauses.is_empty() {
        format!("SELECT {cols} FROM {}", table.as_str())
    } else {
        format!(
            "SELECT {cols} FROM {} WHERE {}",
            table.as_str(),
            clauses.join(" AND ")
        )
    }
}

fn decode_row(table: SyncTable, row: &Row<'_>) -> Result<SyncRecord, AppError> {
    let meta = decode_meta(row, 0).map_err(map_sql_err)?;
    match table {
        SyncTable::GoalAreas => Ok(SyncRecord::GoalArea(GoalArea {
            meta,
            name: row.get(5).map_err(map_sql_err)?,
            sort_order: row.get(6).map_err(map_sql_err)?,
        })),
        SyncTable::DayModes => {
            let weekdays_raw: String = row.get(7).map_err(map_sql_err)?;
            let is_default: i64 = row.get(8).map_err(map_sql_err)?;
            Ok(SyncRecord::DayMode(DayMode {
                meta,
                name: row.get(5).map_err(map_sql_err)?,
                shutdown_minute: row.get(6).map_err(map_sql_err)?,
                weekdays: decode_weekdays(&weekdays_raw)?,
                is_default: is_default != 0,
                sort_order: row.get(9).map_err(map_sql_err)?,
            }))
        }
        SyncTable::Goals => {
            let unit_raw: String = row.get(8).map_err(map_sql_err)?;
            let archived: i64 = row.get(13).map_err(map_sql_err)?;
            Ok(SyncRecord::Goal(Goal {
                meta,
                title: row.get(5).map_err(map_sql_err)?,
                area_id: row.get(6).map_err(map_sql_err)?,
                area: row.get(7).map_err(map_sql_err)?,
                target_unit: GoalTargetUnit::parse_or_minutes(&unit_raw),
                weekly_target: row.get(9).map_err(map_sql_err)?,
                target_date: row.get(10).map_err(map_sql_err)?,
                completed_at: row.get(11).map_err(map_sql_err)?,
                sort_order: row.get(12).map_err(map_sql_err)?,
                archived: archived != 0,
            }))
        }
        SyncTable::BlockTemplates => {
            let is_rest: i64 = row.get(7).map_err(map_sql_err)?;
            let color_raw: String = row.get(9).map_err(map_sql_err)?;
            Ok(SyncRecord::BlockTemplate(BlockTemplate {
                meta,
                title: row.get(5).map_err(map_sql_err)?,
                area_id: row.get(6).map_err(map_sql_err)?,
                is_rest: is_rest != 0,
                goal_id: row.get(8).map_err(map_sql_err)?,
                color: BlockColor::normalize(&color_raw),
                sort_order: row.get(10).map_err(map_sql_err)?,
            }))
        }
        SyncTable::ModeBlocks => {
            let cat_raw: String = row.get(8).map_err(map_sql_err)?;
            let color_raw: String = row.get(9).map_err(map_sql_err)?;
            Ok(SyncRecord::ModeBlock(ModeBlock {
                meta,
                mode_id: row.get(5).map_err(map_sql_err)?,
                template_id: row.get(6).map_err(map_sql_err)?,
                title: row.get(7).map_err(map_sql_err)?,
                category: BlockCategory::parse_or_custom(&cat_raw),
                color: BlockColor::normalize(&color_raw),
                start_minute: row.get(10).map_err(map_sql_err)?,
                end_minute: row.get(11).map_err(map_sql_err)?,
                goal_id: row.get(12).map_err(map_sql_err)?,
                sort_order: row.get(13).map_err(map_sql_err)?,
            }))
        }
        SyncTable::DayInstances => Ok(SyncRecord::DayInstance(DayInstance {
            meta,
            date_key: row.get(5).map_err(map_sql_err)?,
            mode_id: row.get(6).map_err(map_sql_err)?,
            shutdown_minute: row.get(7).map_err(map_sql_err)?,
            shutdown_completed_at: row.get(8).map_err(map_sql_err)?,
            reflection_note: row.get(9).map_err(map_sql_err)?,
        })),
        SyncTable::DayBlocks => {
            let cat_raw: String = row.get(9).map_err(map_sql_err)?;
            let color_raw: String = row.get(10).map_err(map_sql_err)?;
            let status_raw: String = row.get(13).map_err(map_sql_err)?;
            let is_overtime: i64 = row.get(16).map_err(map_sql_err)?;
            let friction_raw: Option<String> = row.get(17).map_err(map_sql_err)?;
            Ok(SyncRecord::DayBlock(DayBlock {
                meta,
                date_key: row.get(5).map_err(map_sql_err)?,
                source_mode_block_id: row.get(6).map_err(map_sql_err)?,
                goal_id: row.get(7).map_err(map_sql_err)?,
                title: row.get(8).map_err(map_sql_err)?,
                category: BlockCategory::parse_or_custom(&cat_raw),
                color: BlockColor::normalize(&color_raw),
                start_minute: row.get(11).map_err(map_sql_err)?,
                end_minute: row.get(12).map_err(map_sql_err)?,
                status: BlockStatus::from_str_opt(&status_raw).unwrap_or(BlockStatus::Planned),
                actual_minutes: row.get(14).map_err(map_sql_err)?,
                moved_to_date: row.get(15).map_err(map_sql_err)?,
                is_overtime: is_overtime != 0,
                friction_tag: friction_raw.as_deref().and_then(FrictionTag::normalize),
                friction_note: row.get(18).map_err(map_sql_err)?,
            }))
        }
        SyncTable::Habits => {
            let archived: i64 = row.get(8).map_err(map_sql_err)?;
            Ok(SyncRecord::Habit(Habit {
                meta,
                title: row.get(5).map_err(map_sql_err)?,
                weekly_target_days: row.get(6).map_err(map_sql_err)?,
                sort_order: row.get(7).map_err(map_sql_err)?,
                archived: archived != 0,
            }))
        }
        SyncTable::HabitLogs => {
            let completed: i64 = row.get(7).map_err(map_sql_err)?;
            Ok(SyncRecord::HabitLog(HabitLog {
                meta,
                habit_id: row.get(5).map_err(map_sql_err)?,
                date_key: row.get(6).map_err(map_sql_err)?,
                completed: completed != 0,
            }))
        }
        SyncTable::KaizenReviews => Ok(SyncRecord::KaizenReview(KaizenReview {
            meta,
            week_start_key: row.get(5).map_err(map_sql_err)?,
            keep_note: row.get(6).map_err(map_sql_err)?,
            adjust_note: row.get(7).map_err(map_sql_err)?,
            completed_at: row.get(8).map_err(map_sql_err)?,
        })),
    }
}

fn upsert_record(tx: &Transaction<'_>, rec: &SyncRecord) -> Result<(), AppError> {
    match rec {
        SyncRecord::GoalArea(r) => {
            tx.execute(
                r#"INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     name = excluded.name,
                     sort_order = excluded.sort_order,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.name,
                    r.sort_order,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::DayMode(r) => {
            let weekdays_json = serde_json::to_string(&r.weekdays)
                .map_err(|e| AppError::Storage(format!("weekdays encode failed: {e}")))?;
            tx.execute(
                r#"INSERT INTO day_modes (id, user_id, name, shutdown_minute, weekdays_json, is_default, sort_order, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     name = excluded.name,
                     shutdown_minute = excluded.shutdown_minute,
                     weekdays_json = excluded.weekdays_json,
                     is_default = excluded.is_default,
                     sort_order = excluded.sort_order,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.name,
                    r.shutdown_minute,
                    weekdays_json,
                    i64::from(r.is_default),
                    r.sort_order,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::Goal(r) => {
            tx.execute(
                r#"INSERT INTO goals (id, user_id, title, area_id, area, target_unit, weekly_target, target_date, completed_at, sort_order, archived, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     title = excluded.title,
                     area_id = excluded.area_id,
                     area = excluded.area,
                     target_unit = excluded.target_unit,
                     weekly_target = excluded.weekly_target,
                     target_date = excluded.target_date,
                     completed_at = excluded.completed_at,
                     sort_order = excluded.sort_order,
                     archived = excluded.archived,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.title,
                    r.area_id,
                    r.area,
                    r.target_unit.as_str(),
                    r.weekly_target,
                    r.target_date,
                    r.completed_at,
                    r.sort_order,
                    i64::from(r.archived),
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::BlockTemplate(r) => {
            tx.execute(
                r#"INSERT INTO block_templates (id, user_id, title, area_id, is_rest, goal_id, color, sort_order, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     title = excluded.title,
                     area_id = excluded.area_id,
                     is_rest = excluded.is_rest,
                     goal_id = excluded.goal_id,
                     color = excluded.color,
                     sort_order = excluded.sort_order,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.title,
                    r.area_id,
                    i64::from(r.is_rest),
                    r.goal_id,
                    r.color.as_str(),
                    r.sort_order,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::ModeBlock(r) => {
            tx.execute(
                r#"INSERT INTO mode_blocks (id, user_id, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     mode_id = excluded.mode_id,
                     template_id = excluded.template_id,
                     title = excluded.title,
                     category = excluded.category,
                     color = excluded.color,
                     start_minute = excluded.start_minute,
                     end_minute = excluded.end_minute,
                     goal_id = excluded.goal_id,
                     sort_order = excluded.sort_order,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.mode_id,
                    r.template_id,
                    r.title,
                    r.category.as_str(),
                    r.color.as_str(),
                    r.start_minute,
                    r.end_minute,
                    r.goal_id,
                    r.sort_order,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::DayInstance(r) => {
            tx.execute(
                r#"INSERT INTO day_instances (id, user_id, date_key, mode_id, shutdown_minute, shutdown_completed_at, reflection_note, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     date_key = excluded.date_key,
                     mode_id = excluded.mode_id,
                     shutdown_minute = excluded.shutdown_minute,
                     shutdown_completed_at = excluded.shutdown_completed_at,
                     reflection_note = excluded.reflection_note,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.date_key,
                    r.mode_id,
                    r.shutdown_minute,
                    r.shutdown_completed_at,
                    r.reflection_note,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::DayBlock(r) => {
            tx.execute(
                r#"INSERT INTO day_blocks (id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute, status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     date_key = excluded.date_key,
                     source_mode_block_id = excluded.source_mode_block_id,
                     goal_id = excluded.goal_id,
                     title = excluded.title,
                     category = excluded.category,
                     color = excluded.color,
                     start_minute = excluded.start_minute,
                     end_minute = excluded.end_minute,
                     status = excluded.status,
                     actual_minutes = excluded.actual_minutes,
                     moved_to_date = excluded.moved_to_date,
                     is_overtime = excluded.is_overtime,
                     friction_tag = excluded.friction_tag,
                     friction_note = excluded.friction_note,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.date_key,
                    r.source_mode_block_id,
                    r.goal_id,
                    r.title,
                    r.category.as_str(),
                    r.color.as_str(),
                    r.start_minute,
                    r.end_minute,
                    r.status.as_str(),
                    r.actual_minutes,
                    r.moved_to_date,
                    i64::from(r.is_overtime),
                    r.friction_tag.map(FrictionTag::as_str),
                    r.friction_note,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::Habit(r) => {
            tx.execute(
                r#"INSERT INTO habits (id, user_id, title, weekly_target_days, sort_order, archived, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     title = excluded.title,
                     weekly_target_days = excluded.weekly_target_days,
                     sort_order = excluded.sort_order,
                     archived = excluded.archived,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.title,
                    r.weekly_target_days,
                    r.sort_order,
                    i64::from(r.archived),
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::HabitLog(r) => {
            tx.execute(
                r#"INSERT INTO habit_logs (id, user_id, habit_id, date_key, completed, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     habit_id = excluded.habit_id,
                     date_key = excluded.date_key,
                     completed = excluded.completed,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.habit_id,
                    r.date_key,
                    i64::from(r.completed),
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
        SyncRecord::KaizenReview(r) => {
            tx.execute(
                r#"INSERT INTO kaizen_reviews (id, user_id, week_start_key, keep_note, adjust_note, completed_at, updated_at, deleted_at, sync_state)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                   ON CONFLICT(id) DO UPDATE SET
                     user_id = excluded.user_id,
                     week_start_key = excluded.week_start_key,
                     keep_note = excluded.keep_note,
                     adjust_note = excluded.adjust_note,
                     completed_at = excluded.completed_at,
                     updated_at = excluded.updated_at,
                     deleted_at = excluded.deleted_at,
                     sync_state = excluded.sync_state"#,
                params![
                    r.meta.id,
                    r.meta.user_id,
                    r.week_start_key,
                    r.keep_note,
                    r.adjust_note,
                    r.completed_at,
                    r.meta.updated_at,
                    r.meta.deleted_at,
                    r.meta.sync_state.as_str(),
                ],
            )
            .map_err(map_sql_err)?;
        }
    }
    Ok(())
}

/// Thread-safe native SQLite adapter implementing [`StoragePort`].
///
/// Mutex guards are always acquired and dropped inside synchronous helper calls
/// and never held across `.await` boundaries.
#[derive(Clone)]
pub struct SqliteStorage {
    conn: Arc<Mutex<Connection>>,
}

impl SqliteStorage {
    /// Opens or creates a SQLite database file at `path`, enables WAL mode, and migrates to v5.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, AppError> {
        let mut conn = Connection::open(path).map_err(map_sql_err)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;",
        )
        .map_err(map_sql_err)?;
        schema::migrate(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Opens an isolated in-memory SQLite database migrated to v5.
    pub fn open_in_memory() -> Result<Self, AppError> {
        let mut conn = Connection::open_in_memory().map_err(map_sql_err)?;
        conn.execute_batch("PRAGMA busy_timeout = 5000;")
            .map_err(map_sql_err)?;
        schema::migrate(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Returns the current SQLite `PRAGMA user_version`.
    pub fn user_version(&self) -> Result<i32, AppError> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(map_sql_err)
    }

    fn query_records(
        &self,
        table: SyncTable,
        pending_only: bool,
        deleted_only: Option<bool>,
    ) -> Result<Vec<SyncRecord>, AppError> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let sql = build_select_sql(table, pending_only, deleted_only);
        let mut stmt = conn.prepare(&sql).map_err(map_sql_err)?;
        let mut rows = stmt.query([]).map_err(map_sql_err)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(map_sql_err)? {
            out.push(decode_row(table, row)?);
        }
        Ok(out)
    }

    fn count_pending_sync(&self) -> Result<usize, AppError> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut total = 0usize;
        for table in SyncTable::ALL {
            let sql = format!(
                "SELECT COUNT(*) FROM {} WHERE sync_state = 'pending'",
                table.as_str()
            );
            let n: i64 = conn
                .query_row(&sql, [], |row| row.get(0))
                .map_err(map_sql_err)?;
            total += n.max(0) as usize;
        }
        Ok(total)
    }

    fn get_meta_sync(&self, key: &str) -> Result<Option<String>, AppError> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.query_row(
            "SELECT value FROM sync_meta WHERE key = ?1 LIMIT 1",
            [key],
            |row| row.get(0),
        )
        .optional()
        .map_err(map_sql_err)
    }

    fn get_all_meta_sync(&self) -> Result<Vec<(String, String)>, AppError> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = conn
            .prepare("SELECT key, value FROM sync_meta ORDER BY key ASC")
            .map_err(map_sql_err)?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(map_sql_err)?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(map_sql_err)?);
        }
        Ok(out)
    }

    fn apply_batch_sync(&self, ops: Vec<StorageOp>) -> Result<(), AppError> {
        if ops.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn.transaction().map_err(map_sql_err)?;
        for op in ops {
            match op {
                StorageOp::UpsertRecord(rec) => upsert_record(&tx, &rec)?,
                StorageOp::HardDeleteRecord { table, id } => {
                    let sql = format!("DELETE FROM {} WHERE id = ?1", table.as_str());
                    tx.execute(&sql, [id]).map_err(map_sql_err)?;
                }
                StorageOp::MarkSyncedIfUnchanged {
                    table,
                    id,
                    expected_updated_at,
                } => {
                    let sql = format!(
                        "UPDATE {} SET sync_state = 'synced' WHERE id = ?1 AND updated_at = ?2",
                        table.as_str()
                    );
                    tx.execute(&sql, params![id, expected_updated_at])
                        .map_err(map_sql_err)?;
                }
                StorageOp::SetSyncMeta { key, value } => {
                    tx.execute(
                        r#"INSERT INTO sync_meta (key, value) VALUES (?1, ?2)
                           ON CONFLICT(key) DO UPDATE SET value = excluded.value"#,
                        params![key, value],
                    )
                    .map_err(map_sql_err)?;
                }
                StorageOp::SetSyncMetaMaxInt { key, value } => {
                    tx.execute(
                        r#"INSERT INTO sync_meta (key, value) VALUES (?1, ?2)
                           ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(CAST(sync_meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)"#,
                        params![key, value.to_string()],
                    )
                    .map_err(map_sql_err)?;
                }
                StorageOp::DeleteSyncMeta { key } => {
                    tx.execute("DELETE FROM sync_meta WHERE key = ?1", [key])
                        .map_err(map_sql_err)?;
                }
                StorageOp::ClearAllTables => {
                    for table in SyncTable::ALL_REVERSE {
                        let sql = format!("DELETE FROM {}", table.as_str());
                        tx.execute(&sql, []).map_err(map_sql_err)?;
                    }
                }
            }
        }
        tx.commit().map_err(map_sql_err)?;
        Ok(())
    }
}

impl StoragePort for SqliteStorage {
    async fn list_all_records(&self, table: SyncTable) -> Result<Vec<SyncRecord>, AppError> {
        self.query_records(table, false, None)
    }

    async fn list_pending_records(
        &self,
        table: SyncTable,
        deleted_only: Option<bool>,
    ) -> Result<Vec<SyncRecord>, AppError> {
        self.query_records(table, true, deleted_only)
    }

    async fn count_pending_changes(&self) -> Result<usize, AppError> {
        self.count_pending_sync()
    }

    async fn get_sync_meta(&self, key: &str) -> Result<Option<String>, AppError> {
        self.get_meta_sync(key)
    }

    async fn get_all_sync_meta(&self) -> Result<Vec<(String, String)>, AppError> {
        self.get_all_meta_sync()
    }

    async fn apply_batch(&self, ops: Vec<StorageOp>) -> Result<(), AppError> {
        self.apply_batch_sync(ops)
    }
}
