export const SCHEMA_VERSION = 3;

/** Ordered DDL statements for Kaizen Flow's local SQLite v1 baseline schema. */
export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS day_modes (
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
  )`,
  `CREATE TABLE IF NOT EXISTS goals (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    title TEXT NOT NULL,
    area TEXT NOT NULL,
    target_unit TEXT NOT NULL,
    weekly_target INTEGER NOT NULL,
    has_milestones INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE TABLE IF NOT EXISTS mode_blocks (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    mode_id TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    start_minute INTEGER NOT NULL,
    end_minute INTEGER NOT NULL,
    goal_id TEXT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE TABLE IF NOT EXISTS goal_milestones (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    goal_id TEXT NOT NULL,
    title TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    completed_at INTEGER NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE TABLE IF NOT EXISTS day_instances (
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
  )`,
  `CREATE TABLE IF NOT EXISTS day_blocks (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    date_key TEXT NOT NULL,
    source_mode_block_id TEXT NULL,
    goal_id TEXT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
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
  )`,
  `CREATE TABLE IF NOT EXISTS habits (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    title TEXT NOT NULL,
    weekly_target_days INTEGER NOT NULL DEFAULT 5,
    sort_order INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE TABLE IF NOT EXISTS habit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    habit_id TEXT NOT NULL,
    date_key TEXT NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending',
    UNIQUE(habit_id, date_key)
  )`,
  `CREATE TABLE IF NOT EXISTS kaizen_reviews (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    week_start_key TEXT NOT NULL UNIQUE,
    keep_note TEXT NOT NULL DEFAULT '',
    adjust_note TEXT NOT NULL DEFAULT '',
    completed_at INTEGER NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_mode_blocks_mode ON mode_blocks(mode_id, sort_order)`,
  `CREATE INDEX IF NOT EXISTS idx_goal_milestones_goal ON goal_milestones(goal_id, sort_order)`,
  `CREATE INDEX IF NOT EXISTS idx_day_blocks_date ON day_blocks(date_key, start_minute)`,
  `CREATE INDEX IF NOT EXISTS idx_day_blocks_goal ON day_blocks(goal_id, date_key)`,
  `CREATE INDEX IF NOT EXISTS idx_day_blocks_sync ON day_blocks(sync_state, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_habit_logs_date ON habit_logs(date_key, habit_id)`,
];

/** Additive DDL statements introduced in schema v2 (goal_areas table + indexes). */
export const SCHEMA_STATEMENTS_V2: string[] = [
  `CREATE TABLE IF NOT EXISTS goal_areas (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_goal_areas_sort ON goal_areas(sort_order, name)`,
];

/** Additive DDL statements introduced in schema v3 (reusable block_templates catalog). */
export const SCHEMA_STATEMENTS_V3: string[] = [
  `CREATE TABLE IF NOT EXISTS block_templates (
    id TEXT PRIMARY KEY,
    user_id TEXT NULL,
    title TEXT NOT NULL,
    area_id TEXT NOT NULL,
    is_rest INTEGER NOT NULL DEFAULT 0,
    goal_id TEXT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending'
  )`,
  `CREATE INDEX IF NOT EXISTS idx_block_templates_sort ON block_templates(sort_order, title)`,
  `CREATE INDEX IF NOT EXISTS idx_block_templates_area ON block_templates(area_id)`,
];
