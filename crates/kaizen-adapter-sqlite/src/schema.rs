//! SQLite v5 schema DDL and incremental `PRAGMA user_version` migrations.

use std::collections::BTreeSet;

use kaizen_app::AppError;
use rusqlite::{Connection, Transaction};

/// Canonical SQLite user_version matching `kaizen_domain::SCHEMA_VERSION`.
pub const SCHEMA_VERSION: i32 = kaizen_domain::SCHEMA_VERSION as i32;

const V5_TABLE_STATEMENTS: &[&str] = &[
    r#"CREATE TABLE IF NOT EXISTS goal_areas (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS day_modes (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        name TEXT NOT NULL,
        shutdown_minute INTEGER NOT NULL,
        weekdays_json TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        title TEXT NOT NULL,
        area_id TEXT NOT NULL,
        area TEXT NOT NULL,
        target_unit TEXT NOT NULL,
        weekly_target INTEGER NOT NULL,
        target_date TEXT NULL,
        completed_at INTEGER NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS block_templates (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        title TEXT NOT NULL,
        area_id TEXT NOT NULL,
        is_rest INTEGER NOT NULL DEFAULT 0,
        goal_id TEXT NULL,
        color TEXT NOT NULL DEFAULT 'default',
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS mode_blocks (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        mode_id TEXT NOT NULL,
        template_id TEXT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT 'default',
        start_minute INTEGER NOT NULL,
        end_minute INTEGER NOT NULL,
        goal_id TEXT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS day_instances (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        date_key TEXT NOT NULL UNIQUE,
        mode_id TEXT NULL,
        shutdown_minute INTEGER NOT NULL,
        shutdown_completed_at INTEGER NULL,
        reflection_note TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS day_blocks (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        date_key TEXT NOT NULL,
        source_mode_block_id TEXT NULL,
        goal_id TEXT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT 'default',
        start_minute INTEGER NOT NULL,
        end_minute INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'planned',
        actual_minutes INTEGER NOT NULL DEFAULT 0,
        moved_to_date TEXT NULL,
        is_overtime INTEGER NOT NULL DEFAULT 0,
        friction_tag TEXT NULL,
        friction_note TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS habits (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        title TEXT NOT NULL,
        weekly_target_days INTEGER NOT NULL DEFAULT 5,
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS habit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        habit_id TEXT NOT NULL,
        date_key TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending',
        UNIQUE(habit_id, date_key)
    )"#,
    r#"CREATE TABLE IF NOT EXISTS kaizen_reviews (
        id TEXT PRIMARY KEY,
        user_id TEXT NULL,
        week_start_key TEXT NOT NULL UNIQUE,
        keep_note TEXT NOT NULL DEFAULT '',
        adjust_note TEXT NOT NULL DEFAULT '',
        completed_at INTEGER NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER NULL,
        sync_state TEXT NOT NULL DEFAULT 'pending'
    )"#,
    r#"CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    )"#,
];

const V5_INDEX_STATEMENTS: &[&str] = &[
    "CREATE INDEX IF NOT EXISTS idx_goal_areas_sort ON goal_areas(sort_order, name)",
    "CREATE INDEX IF NOT EXISTS idx_goals_sort ON goals(sort_order, updated_at)",
    "CREATE INDEX IF NOT EXISTS idx_block_templates_sort ON block_templates(sort_order, title)",
    "CREATE INDEX IF NOT EXISTS idx_block_templates_area ON block_templates(area_id)",
    "CREATE INDEX IF NOT EXISTS idx_mode_blocks_mode ON mode_blocks(mode_id, sort_order)",
    "CREATE INDEX IF NOT EXISTS idx_mode_blocks_template ON mode_blocks(template_id)",
    "CREATE INDEX IF NOT EXISTS idx_day_blocks_date ON day_blocks(date_key, start_minute)",
    "CREATE INDEX IF NOT EXISTS idx_day_blocks_goal ON day_blocks(goal_id, date_key)",
    "CREATE INDEX IF NOT EXISTS idx_day_blocks_sync ON day_blocks(sync_state, updated_at)",
    "CREATE INDEX IF NOT EXISTS idx_habit_logs_date ON habit_logs(date_key, habit_id)",
];

fn map_sql_err(err: rusqlite::Error) -> AppError {
    AppError::Storage(err.to_string())
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, AppError> {
    let exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |row| row.get(0),
        )
        .map_err(map_sql_err)?;
    Ok(exists > 0)
}

fn table_columns(tx: &Transaction<'_>, table: &str) -> Result<BTreeSet<String>, AppError> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = tx.prepare(&sql).map_err(map_sql_err)?;
    let iter = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(map_sql_err)?;
    let mut cols = BTreeSet::new();
    for item in iter {
        cols.insert(item.map_err(map_sql_err)?);
    }
    Ok(cols)
}

fn add_column_if_missing(
    tx: &Transaction<'_>,
    table: &str,
    col: &str,
    definition: &str,
) -> Result<(), AppError> {
    let cols = table_columns(tx, table)?;
    if !cols.contains(col) {
        let sql = format!("ALTER TABLE {table} ADD COLUMN {col} {definition}");
        tx.execute_batch(&sql).map_err(map_sql_err)?;
    }
    Ok(())
}

/// Applies fresh v5 schema creation or incremental v1–v4 -> v5 upgrades atomically.
pub fn migrate(conn: &mut Connection) -> Result<(), AppError> {
    let current_version: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(map_sql_err)?;

    if current_version >= SCHEMA_VERSION {
        return Ok(());
    }

    let has_legacy_tables = table_exists(conn, "day_modes")?;

    // Fast path for brand-new databases.
    if current_version == 0 && !has_legacy_tables {
        let tx = conn.transaction().map_err(map_sql_err)?;
        for ddl in V5_TABLE_STATEMENTS {
            tx.execute_batch(ddl).map_err(map_sql_err)?;
        }
        for idx in V5_INDEX_STATEMENTS {
            tx.execute_batch(idx).map_err(map_sql_err)?;
        }
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(map_sql_err)?;
        tx.commit().map_err(map_sql_err)?;
        return Ok(());
    }

    // Incremental upgrade path for legacy v1..v4 databases.
    let tx = conn.transaction().map_err(map_sql_err)?;

    if current_version < 2 {
        tx.execute_batch(
            r#"CREATE TABLE IF NOT EXISTS goal_areas (
                id TEXT PRIMARY KEY,
                user_id TEXT NULL,
                name TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER NULL,
                sync_state TEXT NOT NULL DEFAULT 'pending'
            )"#,
        )
        .map_err(map_sql_err)?;
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_goal_areas_sort ON goal_areas(sort_order, name)",
        )
        .map_err(map_sql_err)?;
        add_column_if_missing(&tx, "goals", "area_id", "TEXT NOT NULL DEFAULT ''")?;
    }

    if current_version < 3 {
        tx.execute_batch(
            r#"CREATE TABLE IF NOT EXISTS block_templates (
                id TEXT PRIMARY KEY,
                user_id TEXT NULL,
                title TEXT NOT NULL,
                area_id TEXT NOT NULL,
                is_rest INTEGER NOT NULL DEFAULT 0,
                goal_id TEXT NULL,
                color TEXT NOT NULL DEFAULT 'default',
                sort_order INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                deleted_at INTEGER NULL,
                sync_state TEXT NOT NULL DEFAULT 'pending'
            )"#,
        )
        .map_err(map_sql_err)?;
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_block_templates_sort ON block_templates(sort_order, title)",
        )
        .map_err(map_sql_err)?;
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_block_templates_area ON block_templates(area_id)",
        )
        .map_err(map_sql_err)?;
        add_column_if_missing(&tx, "mode_blocks", "template_id", "TEXT NULL")?;
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_mode_blocks_template ON mode_blocks(template_id)",
        )
        .map_err(map_sql_err)?;
    }

    if current_version < 4 {
        tx.execute_batch(
            r#"DROP INDEX IF EXISTS idx_goal_milestones_goal;
               DROP TABLE IF EXISTS goal_milestones;
               DELETE FROM sync_meta WHERE key IN ('cursor:goal_milestones', 'last_pulled_seq:goal_milestones');"#,
        )
        .map_err(map_sql_err)?;
        add_column_if_missing(&tx, "goals", "target_date", "TEXT NULL")?;
        add_column_if_missing(&tx, "goals", "completed_at", "INTEGER NULL")?;
        for table in ["block_templates", "mode_blocks", "day_blocks"] {
            add_column_if_missing(&tx, table, "color", "TEXT NOT NULL DEFAULT 'default'")?;
        }
    }

    if current_version < 5 {
        add_column_if_missing(&tx, "goals", "sort_order", "INTEGER NOT NULL DEFAULT 0")?;
        tx.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_goals_sort ON goals(sort_order, updated_at)",
        )
        .map_err(map_sql_err)?;

        let existing_goals: Vec<(String, i32)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id, sort_order FROM goals WHERE deleted_at IS NULL ORDER BY updated_at ASC, id ASC",
                )
                .map_err(map_sql_err)?;
            let rows = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(map_sql_err)?;
            let mut collected = Vec::new();
            for row in rows {
                collected.push(row.map_err(map_sql_err)?);
            }
            collected
        };

        let has_custom_order = existing_goals
            .iter()
            .any(|(_, sort_order)| *sort_order != 0);
        if !has_custom_order {
            for (idx, (id, _)) in existing_goals.into_iter().enumerate() {
                tx.execute(
                    "UPDATE goals SET sort_order = ?1 WHERE id = ?2",
                    rusqlite::params![idx as i32, id],
                )
                .map_err(map_sql_err)?;
            }
        }
    }

    for ddl in V5_TABLE_STATEMENTS {
        tx.execute_batch(ddl).map_err(map_sql_err)?;
    }
    for idx in V5_INDEX_STATEMENTS {
        tx.execute_batch(idx).map_err(map_sql_err)?;
    }
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(map_sql_err)?;
    tx.commit().map_err(map_sql_err)?;
    Ok(())
}
