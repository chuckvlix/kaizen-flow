import type { SQLCommand, SQLValue } from '../../app.contract.d.ts';
import {
  blockDurationMinutes,
  formatMinute,
  getIsoWeekDates,
  normalizeOptionalDateKey,
  parseDateKey,
} from '../domain/dates.ts';
import { computeWeeklyKaizenSummary } from '../domain/kaizen.ts';
import { moveIdToTarget } from '../domain/weekly.ts';
import {
  createDayInstance,
  findOverlappingBlock,
  materializeDayBlocks,
  planModeSwitch,
  planMoveBlockToDate,
  selectModeForDate,
} from '../domain/schedule.ts';
import { buildDefaultGoalAreas, buildStarterSeed } from '../domain/seed.ts';
import {
  DEFAULT_GOAL_AREA_KEYS,
  DEFAULT_GOAL_AREA_LABELS,
  categoryFromAreaAndRest,
  normalizeBlockColor,
  type BlockCategory,
  type BlockColor,
  type BlockStatus,
  type BlockTemplate,
  type DayBlock,
  type DayInstance,
  type DayMode,
  type FrictionTag,
  type Goal,
  type GoalArea,
  type GoalAreaRecord,
  type GoalLifetimeEffort,
  type GoalTargetUnit,
  type Habit,
  type HabitLog,
  type IdGenerator,
  type KaizenReview,
  type ModeBlock,
  type SyncState,
  type WeeklyKaizenSummary,
} from '../domain/types.ts';
import {
  asBool,
  asNullableNumber,
  asNullableString,
  asNumber,
  asString,
  type DbAdapter,
} from './sqlite.ts';

function defaultIdGenerator(): string {
  return crypto.randomUUID();
}

function mapDayMode(row: SQLValue[]): DayMode {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    name: asString(row[2]),
    shutdown_minute: asNumber(row[3]),
    weekdays: JSON.parse(asString(row[4], '[]')) as number[],
    is_default: asBool(row[5]),
    sort_order: asNumber(row[6]),
    updated_at: asNumber(row[7]),
    deleted_at: asNullableNumber(row[8]),
    sync_state: asString(row[9], 'pending') as SyncState,
  };
}

function mapBlockTemplate(row: SQLValue[]): BlockTemplate {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    title: asString(row[2]),
    area_id: asString(row[3]),
    is_rest: asBool(row[4]),
    goal_id: asNullableString(row[5]),
    color: normalizeBlockColor(row[6]),
    sort_order: asNumber(row[7]),
    updated_at: asNumber(row[8]),
    deleted_at: asNullableNumber(row[9]),
    sync_state: asString(row[10], 'pending') as SyncState,
  };
}

function mapModeBlock(row: SQLValue[]): ModeBlock {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    mode_id: asString(row[2]),
    template_id: asNullableString(row[3]),
    title: asString(row[4]),
    category: asString(row[5]) as BlockCategory,
    color: normalizeBlockColor(row[6]),
    start_minute: asNumber(row[7]),
    end_minute: asNumber(row[8]),
    goal_id: asNullableString(row[9]),
    sort_order: asNumber(row[10]),
    updated_at: asNumber(row[11]),
    deleted_at: asNullableNumber(row[12]),
    sync_state: asString(row[13], 'pending') as SyncState,
  };
}

function mapGoalArea(row: SQLValue[]): GoalAreaRecord {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    name: asString(row[2]),
    sort_order: asNumber(row[3]),
    updated_at: asNumber(row[4]),
    deleted_at: asNullableNumber(row[5]),
    sync_state: asString(row[6], 'pending') as SyncState,
  };
}

function mapGoal(row: SQLValue[]): Goal {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    title: asString(row[2]),
    area_id: asString(row[3]),
    area: asString(row[4]) as GoalArea,
    target_unit: asString(row[5]) as GoalTargetUnit,
    weekly_target: asNumber(row[6]),
    target_date: asNullableString(row[7]),
    completed_at: asNullableNumber(row[8]),
    sort_order: asNumber(row[9]),
    archived: asBool(row[10]),
    updated_at: asNumber(row[11]),
    deleted_at: asNullableNumber(row[12]),
    sync_state: asString(row[13], 'pending') as SyncState,
  };
}

function mapDayInstance(row: SQLValue[]): DayInstance {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    date_key: asString(row[2]),
    mode_id: asNullableString(row[3]),
    shutdown_minute: asNumber(row[4]),
    shutdown_completed_at: asNullableNumber(row[5]),
    reflection_note: asString(row[6]),
    updated_at: asNumber(row[7]),
    deleted_at: asNullableNumber(row[8]),
    sync_state: asString(row[9], 'pending') as SyncState,
  };
}

function mapDayBlock(row: SQLValue[]): DayBlock {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    date_key: asString(row[2]),
    source_mode_block_id: asNullableString(row[3]),
    goal_id: asNullableString(row[4]),
    title: asString(row[5]),
    category: asString(row[6]) as BlockCategory,
    color: normalizeBlockColor(row[7]),
    start_minute: asNumber(row[8]),
    end_minute: asNumber(row[9]),
    status: asString(row[10], 'planned') as BlockStatus,
    actual_minutes: asNumber(row[11]),
    moved_to_date: asNullableString(row[12]),
    is_overtime: asBool(row[13]),
    friction_tag: asNullableString(row[14]) as FrictionTag | null,
    friction_note: asString(row[15]),
    updated_at: asNumber(row[16]),
    deleted_at: asNullableNumber(row[17]),
    sync_state: asString(row[18], 'pending') as SyncState,
  };
}

function mapHabit(row: SQLValue[]): Habit {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    title: asString(row[2]),
    weekly_target_days: asNumber(row[3]),
    sort_order: asNumber(row[4]),
    archived: asBool(row[5]),
    updated_at: asNumber(row[6]),
    deleted_at: asNullableNumber(row[7]),
    sync_state: asString(row[8], 'pending') as SyncState,
  };
}

function mapHabitLog(row: SQLValue[]): HabitLog {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    habit_id: asString(row[2]),
    date_key: asString(row[3]),
    completed: asBool(row[4]),
    updated_at: asNumber(row[5]),
    deleted_at: asNullableNumber(row[6]),
    sync_state: asString(row[7], 'pending') as SyncState,
  };
}

function insertDayInstanceCommand(inst: DayInstance): SQLCommand {
  return {
    sql: `INSERT INTO day_instances
      (id, user_id, date_key, mode_id, shutdown_minute, shutdown_completed_at, reflection_note, updated_at, deleted_at, sync_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      inst.id,
      inst.user_id,
      inst.date_key,
      inst.mode_id,
      inst.shutdown_minute,
      inst.shutdown_completed_at,
      inst.reflection_note,
      inst.updated_at,
      inst.deleted_at,
      inst.sync_state,
    ],
  };
}

function insertDayBlockCommand(b: DayBlock): SQLCommand {
  return {
    sql: `INSERT INTO day_blocks
      (id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute,
       status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      b.id,
      b.user_id,
      b.date_key,
      b.source_mode_block_id,
      b.goal_id,
      b.title,
      b.category,
      b.color,
      b.start_minute,
      b.end_minute,
      b.status,
      b.actual_minutes,
      b.moved_to_date,
      Number(b.is_overtime),
      b.friction_tag,
      b.friction_note,
      b.updated_at,
      b.deleted_at,
      b.sync_state,
    ],
  };
}

const MARK_GUEST_DIRTY_CMD: SQLCommand = {
  sql: `INSERT INTO sync_meta (key, value) VALUES ('guest_pristine', '0')
        ON CONFLICT(key) DO UPDATE SET value = '0'`,
};

/** Seed starter Day Modes, Goals, Milestones, and Habits once when the database is empty and unowned. */
export async function ensureSeeded(
  db: DbAdapter,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
): Promise<boolean> {
  const ownerRes = await db.query(
    `SELECT value FROM sync_meta WHERE key = 'owner_user_id' LIMIT 1`,
  );
  const ownerUserId = ownerRes.rows[0] ? asString(ownerRes.rows[0][0]) : '';
  if (ownerUserId.length > 0) return false;

  const existing = await db.query('SELECT COUNT(*) FROM day_modes');
  if (asNumber(existing.rows[0]?.[0]) > 0) return false;

  const seed = buildStarterSeed(nowMs, nextId);
  const commands: SQLCommand[] = [];

  for (const a of seed.goalAreas) {
    commands.push({
      sql: `INSERT INTO goal_areas
        (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [a.id, a.user_id, a.name, a.sort_order, a.updated_at, a.deleted_at, a.sync_state],
    });
  }

  for (const m of seed.dayModes) {
    commands.push({
      sql: `INSERT INTO day_modes
        (id, user_id, name, shutdown_minute, weekdays_json, is_default, sort_order, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        m.id,
        m.user_id,
        m.name,
        m.shutdown_minute,
        JSON.stringify(m.weekdays),
        Number(m.is_default),
        m.sort_order,
        m.updated_at,
        m.deleted_at,
        m.sync_state,
      ],
    });
  }

  for (const g of seed.goals) {
    commands.push({
      sql: `INSERT INTO goals
        (id, user_id, title, area_id, area, target_unit, weekly_target, target_date, completed_at, sort_order, archived, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        g.id,
        g.user_id,
        g.title,
        g.area_id,
        g.area,
        g.target_unit,
        g.weekly_target,
        g.target_date,
        g.completed_at,
        g.sort_order,
        Number(g.archived),
        g.updated_at,
        g.deleted_at,
        g.sync_state,
      ],
    });
  }

  for (const bt of seed.blockTemplates) {
    commands.push({
      sql: `INSERT INTO block_templates
        (id, user_id, title, area_id, is_rest, goal_id, color, sort_order, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        bt.id,
        bt.user_id,
        bt.title,
        bt.area_id,
        Number(bt.is_rest),
        bt.goal_id,
        bt.color,
        bt.sort_order,
        bt.updated_at,
        bt.deleted_at,
        bt.sync_state,
      ],
    });
  }

  for (const mb of seed.modeBlocks) {
    commands.push({
      sql: `INSERT INTO mode_blocks
        (id, user_id, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        mb.id,
        mb.user_id,
        mb.mode_id,
        mb.template_id,
        mb.title,
        mb.category,
        mb.color,
        mb.start_minute,
        mb.end_minute,
        mb.goal_id,
        mb.sort_order,
        mb.updated_at,
        mb.deleted_at,
        mb.sync_state,
      ],
    });
  }

  for (const h of seed.habits) {
    commands.push({
      sql: `INSERT INTO habits
        (id, user_id, title, weekly_target_days, sort_order, archived, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        h.id,
        h.user_id,
        h.title,
        h.weekly_target_days,
        h.sort_order,
        Number(h.archived),
        h.updated_at,
        h.deleted_at,
        h.sync_state,
      ],
    });
  }

  commands.push(
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('seed_created_at', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      params: [String(nowMs)],
    },
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('seed_row_ids', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      params: [
        JSON.stringify({
          goal_areas: seed.goalAreas.map((a) => a.id),
          day_modes: seed.dayModes.map((m) => m.id),
          goals: seed.goals.map((g) => g.id),
          block_templates: seed.blockTemplates.map((bt) => bt.id),
          mode_blocks: seed.modeBlocks.map((b) => b.id),
          habits: seed.habits.map((h) => h.id),
        }),
      ],
    },
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('guest_pristine', '1')
            ON CONFLICT(key) DO UPDATE SET value = '1'`,
    },
  );

  await db.transaction(commands);
  return true;
}

/**
 * Seed starter data directly owned by `userId` when an authenticated user's database is empty.
 * Also backfills the 4 default goal areas if an existing remote user somehow has none.
 * When `markFallbackPristine` is true, `owner_user_id` is left unset so a subsequent online sync
 * cleanly replaces untouched fallback seeds if remote data already exists.
 */
export async function ensureUserSeeded(
  db: DbAdapter,
  userId: string,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  markFallbackPristine = false,
): Promise<boolean> {
  const [modesRes, areasRes] = await Promise.all([
    db.query('SELECT COUNT(*) FROM day_modes'),
    db.query('SELECT COUNT(*) FROM goal_areas'),
  ]);
  const modeCount = asNumber(modesRes.rows[0]?.[0], 0);
  const areaCount = asNumber(areasRes.rows[0]?.[0], 0);

  if (modeCount > 0 && areaCount > 0) {
    return false;
  }

  const commands: SQLCommand[] = [];

  if (modeCount === 0 && areaCount === 0) {
    const seed = buildStarterSeed(nowMs, nextId, markFallbackPristine ? null : userId);
    const seedOwnerId = markFallbackPristine ? null : userId;

    for (const a of seed.goalAreas) {
      commands.push({
        sql: `INSERT INTO goal_areas
          (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [a.id, seedOwnerId, a.name, a.sort_order, a.updated_at, a.deleted_at, a.sync_state],
      });
    }
    for (const m of seed.dayModes) {
      commands.push({
        sql: `INSERT INTO day_modes
          (id, user_id, name, shutdown_minute, weekdays_json, is_default, sort_order, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          m.id,
          seedOwnerId,
          m.name,
          m.shutdown_minute,
          JSON.stringify(m.weekdays),
          Number(m.is_default),
          m.sort_order,
          m.updated_at,
          m.deleted_at,
          m.sync_state,
        ],
      });
    }
    for (const g of seed.goals) {
      commands.push({
        sql: `INSERT INTO goals
          (id, user_id, title, area_id, area, target_unit, weekly_target, target_date, completed_at, sort_order, archived, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          g.id,
          seedOwnerId,
          g.title,
          g.area_id,
          g.area,
          g.target_unit,
          g.weekly_target,
          g.target_date,
          g.completed_at,
          g.sort_order,
          Number(g.archived),
          g.updated_at,
          g.deleted_at,
          g.sync_state,
        ],
      });
    }
    for (const bt of seed.blockTemplates) {
      commands.push({
        sql: `INSERT INTO block_templates
          (id, user_id, title, area_id, is_rest, goal_id, color, sort_order, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          bt.id,
          seedOwnerId,
          bt.title,
          bt.area_id,
          Number(bt.is_rest),
          bt.goal_id,
          bt.color,
          bt.sort_order,
          bt.updated_at,
          bt.deleted_at,
          bt.sync_state,
        ],
      });
    }
    for (const mb of seed.modeBlocks) {
      commands.push({
        sql: `INSERT INTO mode_blocks
          (id, user_id, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          mb.id,
          seedOwnerId,
          mb.mode_id,
          mb.template_id,
          mb.title,
          mb.category,
          mb.color,
          mb.start_minute,
          mb.end_minute,
          mb.goal_id,
          mb.sort_order,
          mb.updated_at,
          mb.deleted_at,
          mb.sync_state,
        ],
      });
    }
    for (const h of seed.habits) {
      commands.push({
        sql: `INSERT INTO habits
          (id, user_id, title, weekly_target_days, sort_order, archived, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          h.id,
          seedOwnerId,
          h.title,
          h.weekly_target_days,
          h.sort_order,
          Number(h.archived),
          h.updated_at,
          h.deleted_at,
          h.sync_state,
        ],
      });
    }

    commands.push(
      {
        sql: `INSERT INTO sync_meta (key, value) VALUES ('seed_created_at', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        params: [String(nowMs)],
      },
      {
        sql: `INSERT INTO sync_meta (key, value) VALUES ('seed_row_ids', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        params: [
          JSON.stringify({
            goal_areas: seed.goalAreas.map((a) => a.id),
            day_modes: seed.dayModes.map((m) => m.id),
            goals: seed.goals.map((g) => g.id),
            block_templates: seed.blockTemplates.map((bt) => bt.id),
            mode_blocks: seed.modeBlocks.map((b) => b.id),
            habits: seed.habits.map((h) => h.id),
          }),
        ],
      },
      {
        sql: `INSERT INTO sync_meta (key, value) VALUES ('guest_pristine', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        params: [markFallbackPristine ? '1' : '0'],
      },
    );
    if (!markFallbackPristine) {
      commands.push({
        sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        params: [userId],
      });
    }

    await db.transaction(commands);
    return true;
  }

  if (areaCount === 0) {
    const defaultAreas = buildDefaultGoalAreas(nowMs, nextId, userId);
    for (const a of defaultAreas) {
      commands.push({
        sql: `INSERT INTO goal_areas
          (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [a.id, userId, a.name, a.sort_order, a.updated_at, a.deleted_at, a.sync_state],
      });
    }
    await db.transaction(commands);
    return true;
  }

  return false;
}

export async function listDayModes(db: DbAdapter): Promise<DayMode[]> {
  const res = await db.query(
    `SELECT id, user_id, name, shutdown_minute, weekdays_json, is_default, sort_order, updated_at, deleted_at, sync_state
     FROM day_modes WHERE deleted_at IS NULL ORDER BY sort_order ASC`,
  );
  return res.rows.map(mapDayMode);
}

export async function listModeBlocks(db: DbAdapter, modeId: string): Promise<ModeBlock[]> {
  const res = await db.query(
    `SELECT id, user_id, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state
     FROM mode_blocks WHERE mode_id = ? AND deleted_at IS NULL ORDER BY start_minute ASC, sort_order ASC`,
    [modeId],
  );
  return res.rows.map(mapModeBlock);
}

export class AreaInUseError extends Error {
  readonly goalCount: number;
  readonly templateCount: number;
  constructor(goalCount: number, templateCount = 0) {
    super(
      templateCount > 0 && goalCount > 0
        ? `Cannot delete area while ${goalCount} goal(s) and ${templateCount} time block template(s) reference it.`
        : templateCount > 0
          ? `Cannot delete area while ${templateCount} time block template(s) reference it.`
          : `Cannot delete area while ${goalCount} goal(s) reference it.`,
    );
    this.name = 'AreaInUseError';
    this.goalCount = goalCount;
    this.templateCount = templateCount;
  }
}

export class TemplateInUseError extends Error {
  readonly blockCount: number;
  constructor(blockCount: number) {
    super(`Cannot delete time block template while ${blockCount} day mode block(s) reference it.`);
    this.name = 'TemplateInUseError';
    this.blockCount = blockCount;
  }
}

export class DuplicateAreaError extends Error {
  constructor(name: string) {
    super(`An area named "${name}" already exists.`);
    this.name = 'DuplicateAreaError';
  }
}

export async function listGoalAreas(db: DbAdapter): Promise<GoalAreaRecord[]> {
  const res = await db.query(
    `SELECT id, user_id, name, sort_order, updated_at, deleted_at, sync_state
     FROM goal_areas WHERE deleted_at IS NULL ORDER BY sort_order ASC, name ASC`,
  );
  return res.rows.map(mapGoalArea);
}

/** Count all non-deleted goals (active AND archived) per area_id. */
export async function countGoalsByArea(db: DbAdapter): Promise<Map<string, number>> {
  const res = await db.query(
    `SELECT area_id, COUNT(*) FROM goals WHERE deleted_at IS NULL GROUP BY area_id`,
  );
  const counts = new Map<string, number>();
  for (const row of res.rows) {
    const id = asString(row[0]);
    if (id) counts.set(id, asNumber(row[1], 0));
  }
  return counts;
}

/** Count all non-deleted activity templates per area_id. */
export async function countTemplatesByArea(db: DbAdapter): Promise<Map<string, number>> {
  const res = await db.query(
    `SELECT area_id, COUNT(*) FROM block_templates WHERE deleted_at IS NULL GROUP BY area_id`,
  );
  const counts = new Map<string, number>();
  for (const row of res.rows) {
    const id = asString(row[0]);
    if (id) counts.set(id, asNumber(row[1], 0));
  }
  return counts;
}

/** Create a new user-defined goal area. Rejects empty and case-insensitive duplicate names. */
export async function createGoalArea(
  db: DbAdapter,
  name: string,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<GoalAreaRecord> {
  const cleanName = name.trim();
  if (!cleanName) {
    throw new Error('Area name cannot be empty.');
  }
  const dup = await db.query(
    `SELECT 1 FROM goal_areas WHERE deleted_at IS NULL AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1`,
    [cleanName],
  );
  if (dup.rows[0]) {
    throw new DuplicateAreaError(cleanName);
  }
  const maxSortRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM goal_areas WHERE deleted_at IS NULL`,
  );
  const area: GoalAreaRecord = {
    id: nextId(),
    user_id: userId,
    name: cleanName,
    sort_order: asNumber(maxSortRes.rows[0]?.[0], -1) + 1,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  await db.transaction([
    {
      sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, NULL, 'pending')`,
      params: [area.id, area.user_id, area.name, area.sort_order, area.updated_at],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
  return area;
}

/** Rename a goal area and keep cached goals.area labels synchronized. */
export async function updateGoalArea(
  db: DbAdapter,
  areaId: string,
  name: string,
  nowMs: number,
): Promise<void> {
  const cleanName = name.trim();
  if (!cleanName) {
    throw new Error('Area name cannot be empty.');
  }
  const existing = await db.query(
    `SELECT id FROM goal_areas WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [areaId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Goal area not found: "${areaId}"`);
  }
  const dup = await db.query(
    `SELECT 1 FROM goal_areas WHERE deleted_at IS NULL AND id != ? AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1`,
    [areaId, cleanName],
  );
  if (dup.rows[0]) {
    throw new DuplicateAreaError(cleanName);
  }
  const nextCategory = categoryFromAreaAndRest(cleanName, false);
  await db.transaction([
    {
      sql: `UPDATE goal_areas
            SET name = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [cleanName, nowMs, areaId],
    },
    {
      sql: `UPDATE goals
            SET area = ?, updated_at = ?, sync_state = 'pending'
            WHERE area_id = ? AND deleted_at IS NULL`,
      params: [cleanName, nowMs, areaId],
    },
    {
      sql: `UPDATE mode_blocks
            SET category = ?, updated_at = ?, sync_state = 'pending'
            WHERE deleted_at IS NULL
              AND template_id IN (
                SELECT id FROM block_templates
                WHERE area_id = ? AND is_rest = 0 AND deleted_at IS NULL
              )
              AND category != ?`,
      params: [nextCategory, nowMs, areaId, nextCategory],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Soft-delete a goal area only when zero non-deleted goals or activity templates reference it. */
export async function deleteGoalArea(
  db: DbAdapter,
  areaId: string,
  nowMs: number,
): Promise<void> {
  const [goalCountRes, tplCountRes] = await Promise.all([
    db.query(`SELECT COUNT(*) FROM goals WHERE area_id = ? AND deleted_at IS NULL`, [areaId]),
    db.query(`SELECT COUNT(*) FROM block_templates WHERE area_id = ? AND deleted_at IS NULL`, [
      areaId,
    ]),
  ]);
  const goalCount = asNumber(goalCountRes.rows[0]?.[0], 0);
  const templateCount = asNumber(tplCountRes.rows[0]?.[0], 0);
  if (goalCount > 0 || templateCount > 0) {
    throw new AreaInUseError(goalCount, templateCount);
  }
  await db.transaction([
    {
      sql: `UPDATE goal_areas
            SET deleted_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, areaId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

export async function listGoals(db: DbAdapter): Promise<Goal[]> {
  const res = await db.query(
    `SELECT id, user_id, title, area_id, area, target_unit, weekly_target, target_date, completed_at, sort_order, archived, updated_at, deleted_at, sync_state
     FROM goals WHERE deleted_at IS NULL
     ORDER BY sort_order ASC, updated_at ASC, id ASC`,
  );
  return res.rows.map(mapGoal);
}

export async function listHabits(db: DbAdapter): Promise<Habit[]> {
  const res = await db.query(
    `SELECT id, user_id, title, weekly_target_days, sort_order, archived, updated_at, deleted_at, sync_state
     FROM habits WHERE deleted_at IS NULL ORDER BY sort_order ASC`,
  );
  return res.rows.map(mapHabit);
}

async function getDayInstanceRow(db: DbAdapter, dateKey: string): Promise<DayInstance | null> {
  const res = await db.query(
    `SELECT id, user_id, date_key, mode_id, shutdown_minute, shutdown_completed_at, reflection_note, updated_at, deleted_at, sync_state
     FROM day_instances WHERE date_key = ? AND deleted_at IS NULL LIMIT 1`,
    [dateKey],
  );
  return res.rows[0] ? mapDayInstance(res.rows[0]) : null;
}

async function listDayBlocksForDate(db: DbAdapter, dateKey: string): Promise<DayBlock[]> {
  const res = await db.query(
    `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute,
            status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state
     FROM day_blocks WHERE date_key = ? AND deleted_at IS NULL ORDER BY start_minute ASC, updated_at ASC`,
    [dateKey],
  );
  return res.rows.map(mapDayBlock);
}

async function listHabitLogsForDate(db: DbAdapter, dateKey: string): Promise<HabitLog[]> {
  const res = await db.query(
    `SELECT id, user_id, habit_id, date_key, completed, updated_at, deleted_at, sync_state
     FROM habit_logs WHERE date_key = ? AND deleted_at IS NULL`,
    [dateKey],
  );
  return res.rows.map(mapHabitLog);
}

export interface DaySchedule {
  instance: DayInstance;
  blocks: DayBlock[];
  habits: Habit[];
  habitLogs: HabitLog[];
}

/**
 * Load a calendar day's instance, blocks, and habits, lazily materializing the
 * day's instance and mode blocks inside a single transaction if it does not exist yet.
 */
export async function getOrCreateDaySchedule(
  db: DbAdapter,
  dateKey: string,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<DaySchedule> {
  let instance = await getDayInstanceRow(db, dateKey);

  if (!instance) {
    const ownerRes = await db.query(
      `SELECT value FROM sync_meta WHERE key = 'owner_user_id' LIMIT 1`,
    );
    const ownerUserId = ownerRes.rows[0] ? asString(ownerRes.rows[0][0]) : '';
    // Keep auto-materialized schedule rows unowned until the first sync claims ownership
    // (`prepareLocalOwner`), so `pruneUntouchedSeedRows` removes untouched fallback days
    // even if the user navigates to another date AFTER an offline edit flipped guest_pristine to '0'.
    const effectiveUserId = !ownerUserId ? null : userId;

    const existingAny = await db.query(
      `SELECT id FROM day_instances WHERE date_key = ? LIMIT 1`,
      [dateKey],
    );
    const modes = await listDayModes(db);
    const chosenMode = selectModeForDate(modes, dateKey);
    const modeBlocks = chosenMode ? await listModeBlocks(db, chosenMode.id) : [];

    instance = createDayInstance(dateKey, chosenMode, nowMs, nextId, effectiveUserId);
    const blocks = materializeDayBlocks(modeBlocks, dateKey, nowMs, nextId, effectiveUserId);

    const commands: SQLCommand[] = [];
    if (existingAny.rows[0]) {
      const revivedId = asString(existingAny.rows[0][0]);
      instance = { ...instance, id: revivedId };
      commands.push({
        sql: `UPDATE day_instances
              SET user_id = COALESCE(user_id, ?), mode_id = ?, shutdown_minute = ?, shutdown_completed_at = NULL,
                  reflection_note = '', updated_at = ?, deleted_at = NULL, sync_state = 'pending'
              WHERE id = ?`,
        params: [effectiveUserId, instance.mode_id, instance.shutdown_minute, nowMs, revivedId],
      });
    } else {
      commands.push(insertDayInstanceCommand(instance));
    }
    for (const block of blocks) {
      commands.push(insertDayBlockCommand(block));
    }
    await db.transaction(commands);
  }

  const [blocks, habits, habitLogs] = await Promise.all([
    listDayBlocksForDate(db, dateKey),
    listHabits(db),
    listHabitLogsForDate(db, dateKey),
  ]);

  return { instance, blocks, habits, habitLogs };
}

/** Switch the DayMode for an existing date without losing completed or custom blocks. */
export async function switchDayMode(
  db: DbAdapter,
  dateKey: string,
  modeId: string,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<void> {
  const schedule = await getOrCreateDaySchedule(db, dateKey, nowMs, nextId, userId);
  const modes = await listDayModes(db);
  const targetMode = modes.find((m) => m.id === modeId);
  if (!targetMode) {
    throw new Error(`DayMode not found: "${modeId}"`);
  }
  const newModeBlocks = await listModeBlocks(db, modeId);
  const { deletedBlockIds, createdBlocks } = planModeSwitch(
    schedule.blocks,
    newModeBlocks,
    dateKey,
    nowMs,
    nextId,
    userId,
  );

  const commands: SQLCommand[] = [
    {
      sql: `UPDATE day_instances
            SET mode_id = ?, shutdown_minute = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ?`,
      params: [targetMode.id, targetMode.shutdown_minute, nowMs, schedule.instance.id],
    },
  ];

  for (const id of deletedBlockIds) {
    commands.push({
      sql: `UPDATE day_blocks SET deleted_at = ?, updated_at = ?, sync_state = 'pending' WHERE id = ?`,
      params: [nowMs, nowMs, id],
    });
  }

  for (const block of createdBlocks) {
    commands.push(insertDayBlockCommand(block));
  }
  commands.push(MARK_GUEST_DIRTY_CMD);

  await db.transaction(commands);
}

/** Update a scheduled block's manual status, actual minutes, optional Kaizen friction tag, and optional goal assignment. */
export async function updateBlockStatus(
  db: DbAdapter,
  blockId: string,
  status: BlockStatus,
  actualMinutes: number | null,
  frictionTag: FrictionTag | null,
  frictionNote: string,
  nowMs: number,
  goalId?: string | null,
): Promise<void> {
  const res = await db.query(
    `SELECT start_minute, end_minute FROM day_blocks WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [blockId],
  );
  if (!res.rows[0]) {
    throw new Error(`DayBlock not found: "${blockId}"`);
  }

  const plannedMinutes = blockDurationMinutes(
    asNumber(res.rows[0][0]),
    asNumber(res.rows[0][1]),
  );
  const resolvedActual =
    status === 'done'
      ? actualMinutes ?? plannedMinutes
      : status === 'partial'
        ? Math.max(0, actualMinutes ?? 0)
        : 0;

  const movedToDateSql = status === 'moved' ? 'moved_to_date' : 'NULL';
  const hasGoalUpdate = goalId !== undefined;
  const sql = hasGoalUpdate
    ? `UPDATE day_blocks
       SET status = ?, actual_minutes = ?, goal_id = ?, moved_to_date = ${movedToDateSql}, friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
       WHERE id = ?`
    : `UPDATE day_blocks
       SET status = ?, actual_minutes = ?, moved_to_date = ${movedToDateSql}, friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
       WHERE id = ?`;
  const params: SQLValue[] = hasGoalUpdate
    ? [status, resolvedActual, goalId, frictionTag, frictionNote, nowMs, blockId]
    : [status, resolvedActual, frictionTag, frictionNote, nowMs, blockId];

  await db.transaction([
    { sql, params },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

export class BlockOverlapError extends Error {
  readonly conflictTitle: string;
  readonly conflictStartMinute: number;
  readonly conflictEndMinute: number;
  constructor(conflictTitle: string, conflictStartMinute: number, conflictEndMinute: number) {
    super(
      `Overlaps with "${conflictTitle}" (${formatMinute(conflictStartMinute)}–${formatMinute(conflictEndMinute)}).`,
    );
    this.name = 'BlockOverlapError';
    this.conflictTitle = conflictTitle;
    this.conflictStartMinute = conflictStartMinute;
    this.conflictEndMinute = conflictEndMinute;
  }
}

async function listOccupyingDayBlocks(db: DbAdapter, dateKey: string): Promise<DayBlock[]> {
  const res = await db.query(
    `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute,
            status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state
     FROM day_blocks
     WHERE date_key = ? AND deleted_at IS NULL AND status NOT IN ('moved', 'skipped')
     ORDER BY start_minute ASC, updated_at ASC`,
    [dateKey],
  );
  return res.rows.map(mapDayBlock);
}

/** Reschedule an existing block's start and end minute within the same calendar date. */
export async function rescheduleBlockTime(
  db: DbAdapter,
  blockId: string,
  startMinute: number,
  endMinute: number,
  frictionTag: FrictionTag | null,
  frictionNote: string,
  nowMs: number,
): Promise<void> {
  if (startMinute < 0 || startMinute >= 1440 || endMinute <= startMinute || endMinute > 1440) {
    throw new Error('End time must be after start time within the same day.');
  }
  const existing = await db.query(
    `SELECT status, date_key FROM day_blocks WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [blockId],
  );
  if (!existing.rows[0]) {
    throw new Error(`DayBlock not found: "${blockId}"`);
  }
  const status = asString(existing.rows[0][0]);
  const dateKey = asString(existing.rows[0][1]);
  const occupying = await listOccupyingDayBlocks(db, dateKey);
  const conflict = findOverlappingBlock(occupying, startMinute, endMinute, blockId);
  if (conflict) {
    throw new BlockOverlapError(conflict.title, conflict.start_minute, conflict.end_minute);
  }
  const commands: SQLCommand[] = [
    status === 'done'
      ? {
          sql: `UPDATE day_blocks
                SET start_minute = ?, end_minute = ?, actual_minutes = ?, friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
                WHERE id = ? AND deleted_at IS NULL`,
          params: [
            startMinute,
            endMinute,
            blockDurationMinutes(startMinute, endMinute),
            frictionTag,
            frictionNote,
            nowMs,
            blockId,
          ],
        }
      : {
          sql: `UPDATE day_blocks
                SET start_minute = ?, end_minute = ?, friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
                WHERE id = ? AND deleted_at IS NULL`,
          params: [startMinute, endMinute, frictionTag, frictionNote, nowMs, blockId],
        },
    MARK_GUEST_DIRTY_CMD,
  ];
  await db.transaction(commands);
}

/**
 * Move a block from its current date to `targetDateKey` atomically.
 * Ensures the target day's instance exists, marks the source block `moved`,
 * and creates a fresh `planned` block on the target day without altering DayModes.
 */
export async function moveBlockToDate(
  db: DbAdapter,
  blockId: string,
  targetDateKey: string,
  frictionTag: FrictionTag | null,
  frictionNote: string,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  targetStartMinute?: number,
  targetEndMinute?: number,
): Promise<DayBlock> {
  // Validates strict calendar existence (rejects e.g. 2026-02-30).
  parseDateKey(targetDateKey);

  const res = await db.query(
    `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute,
            status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state
     FROM day_blocks WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [blockId],
  );
  if (!res.rows[0]) {
    throw new Error(`DayBlock not found: "${blockId}"`);
  }
  const sourceBlock = mapDayBlock(res.rows[0]);

  if (targetDateKey === sourceBlock.date_key) {
    throw new Error('Target date must be different from the current block date.');
  }

  if (sourceBlock.status === 'moved') {
    if (targetDateKey === sourceBlock.moved_to_date) {
      await db.transaction([
        {
          sql: `UPDATE day_blocks
                SET friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
                WHERE id = ?`,
          params: [frictionTag, frictionNote, nowMs, sourceBlock.id],
        },
        MARK_GUEST_DIRTY_CMD,
      ]);
      return {
        ...sourceBlock,
        friction_tag: frictionTag,
        friction_note: frictionNote,
        updated_at: nowMs,
        sync_state: 'pending',
      };
    }
    throw new Error('This block has already been moved. Edit or move the block on the destination day instead.');
  }

  // Materialize target date first if it has not been opened yet.
  await getOrCreateDaySchedule(db, targetDateKey, nowMs, nextId, sourceBlock.user_id);

  const { updatedSource, createdTarget } = planMoveBlockToDate(
    sourceBlock,
    targetDateKey,
    frictionTag,
    frictionNote,
    nowMs,
    nextId,
    targetStartMinute,
    targetEndMinute,
  );
  if (
    createdTarget.start_minute < 0 ||
    createdTarget.start_minute >= 1440 ||
    createdTarget.end_minute <= createdTarget.start_minute ||
    createdTarget.end_minute > 1440
  ) {
    throw new Error('End time must be after start time within the same day.');
  }

  const targetOccupying = await listOccupyingDayBlocks(db, targetDateKey);
  const conflict = findOverlappingBlock(
    targetOccupying,
    createdTarget.start_minute,
    createdTarget.end_minute,
  );
  if (conflict) {
    throw new BlockOverlapError(conflict.title, conflict.start_minute, conflict.end_minute);
  }

  await db.transaction([
    {
      sql: `UPDATE day_blocks
            SET status = ?, actual_minutes = 0, moved_to_date = ?, friction_tag = ?, friction_note = ?,
                updated_at = ?, sync_state = 'pending'
            WHERE id = ?`,
      params: [
        updatedSource.status,
        updatedSource.moved_to_date,
        updatedSource.friction_tag,
        updatedSource.friction_note,
        updatedSource.updated_at,
        updatedSource.id,
      ],
    },
    insertDayBlockCommand(createdTarget),
    MARK_GUEST_DIRTY_CMD,
  ]);

  return createdTarget;
}

export interface AddAdHocBlockInput {
  dateKey: string;
  title: string;
  category: BlockCategory;
  color?: BlockColor;
  startMinute: number;
  endMinute: number;
  goalId: string | null;
  isOvertime: boolean;
  frictionTag: FrictionTag | null;
  frictionNote: string;
  userId?: string | null;
}

/** Add an ad-hoc block (including explicit overtime overrides) to a specific day instance. */
export async function addAdHocBlock(
  db: DbAdapter,
  input: AddAdHocBlockInput,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
): Promise<DayBlock> {
  if (
    input.startMinute < 0 ||
    input.startMinute >= 1440 ||
    input.endMinute <= input.startMinute ||
    input.endMinute > 1440
  ) {
    throw new Error('End time must be after start time within the same day.');
  }
  await getOrCreateDaySchedule(db, input.dateKey, nowMs, nextId, input.userId ?? null);
  const occupying = await listOccupyingDayBlocks(db, input.dateKey);
  const conflict = findOverlappingBlock(occupying, input.startMinute, input.endMinute);
  if (conflict) {
    throw new BlockOverlapError(conflict.title, conflict.start_minute, conflict.end_minute);
  }

  const block: DayBlock = {
    id: nextId(),
    user_id: input.userId ?? null,
    date_key: input.dateKey,
    source_mode_block_id: null,
    goal_id: input.goalId,
    title: input.title,
    category: input.category,
    color: normalizeBlockColor(input.color),
    start_minute: input.startMinute,
    end_minute: input.endMinute,
    status: 'planned',
    actual_minutes: 0,
    moved_to_date: null,
    is_overtime: input.isOvertime,
    friction_tag: input.frictionTag,
    friction_note: input.frictionNote,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };

  await db.transaction([insertDayBlockCommand(block), MARK_GUEST_DIRTY_CMD]);
  return block;
}

/** Mark the guided end-of-day shutdown as completed for a specific date. */
export async function completeDayShutdown(
  db: DbAdapter,
  dateKey: string,
  nowMs: number,
): Promise<void> {
  await db.transaction([
    {
      sql: `UPDATE day_instances
            SET shutdown_completed_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE date_key = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, dateKey],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Toggle a lightweight unscheduled habit for a specific date. */
export async function toggleHabitLog(
  db: DbAdapter,
  habitId: string,
  dateKey: string,
  completed: boolean,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<void> {
  const existing = await db.query(
    `SELECT id FROM habit_logs WHERE habit_id = ? AND date_key = ? LIMIT 1`,
    [habitId, dateKey],
  );

  if (existing.rows[0]) {
    const logId = asString(existing.rows[0][0]);
    await db.transaction([
      {
        sql: `UPDATE habit_logs
              SET completed = ?, deleted_at = NULL, updated_at = ?, sync_state = 'pending'
              WHERE id = ?`,
        params: [Number(completed), nowMs, logId],
      },
      MARK_GUEST_DIRTY_CMD,
    ]);
    return;
  }

  await db.transaction([
    {
      sql: `INSERT INTO habit_logs (id, user_id, habit_id, date_key, completed, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, ?, NULL, 'pending')`,
      params: [nextId(), userId, habitId, dateKey, Number(completed), nowMs],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Load and aggregate weekly Goal, Habit, Overtime, and Kaizen friction metrics for an ISO week. */
export async function getWeeklyOverview(
  db: DbAdapter,
  weekStartKey: string,
): Promise<WeeklyKaizenSummary> {
  const dates = getIsoWeekDates(weekStartKey);
  const startKey = dates[0];
  const endKey = dates[dates.length - 1];

  const [goals, habits, blockRows, habitLogRows] = await Promise.all([
    listGoals(db),
    listHabits(db),
    db.query(
      `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute,
              status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state
       FROM day_blocks WHERE date_key >= ? AND date_key <= ? AND deleted_at IS NULL`,
      [startKey, endKey],
    ),
    db.query(
      `SELECT id, user_id, habit_id, date_key, completed, updated_at, deleted_at, sync_state
       FROM habit_logs WHERE date_key >= ? AND date_key <= ? AND deleted_at IS NULL`,
      [startKey, endKey],
    ),
  ]);

  return computeWeeklyKaizenSummary(
    startKey,
    goals,
    habits,
    blockRows.rows.map(mapDayBlock),
    habitLogRows.rows.map(mapHabitLog),
  );
}

/** Load habits, time blocks, and habit logs across an inclusive date range for multi-week Kaizen trends. */
export async function getKaizenRangeData(
  db: DbAdapter,
  startDateKey: string,
  endDateKey: string,
): Promise<{ habits: Habit[]; blocks: DayBlock[]; habitLogs: HabitLog[] }> {
  const [habits, blockRows, habitLogRows] = await Promise.all([
    listHabits(db),
    db.query(
      `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, color, start_minute, end_minute,
              status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state
       FROM day_blocks WHERE date_key >= ? AND date_key <= ? AND deleted_at IS NULL`,
      [startDateKey, endDateKey],
    ),
    db.query(
      `SELECT id, user_id, habit_id, date_key, completed, updated_at, deleted_at, sync_state
       FROM habit_logs WHERE date_key >= ? AND date_key <= ? AND deleted_at IS NULL`,
      [startDateKey, endDateKey],
    ),
  ]);
  return {
    habits,
    blocks: blockRows.rows.map(mapDayBlock),
    habitLogs: habitLogRows.rows.map(mapHabitLog),
  };
}

/** Aggregate cumulative lifetime effort (total minutes & completed sessions) per goal_id. */
export async function getGoalLifetimeEfforts(
  db: DbAdapter,
): Promise<Map<string, GoalLifetimeEffort>> {
  const res = await db.query(
    `SELECT goal_id, status, start_minute, end_minute, actual_minutes
     FROM day_blocks
     WHERE deleted_at IS NULL AND goal_id IS NOT NULL AND status IN ('done', 'partial')`,
  );
  const totals = new Map<string, GoalLifetimeEffort>();
  for (const row of res.rows) {
    const goalId = asString(row[0]);
    if (!goalId) continue;
    const status = asString(row[1]);
    const planned = blockDurationMinutes(asNumber(row[2]), asNumber(row[3]));
    const actual = asNumber(row[4]);
    const minutes = status === 'done' ? (actual > 0 ? actual : planned) : Math.max(0, actual);
    const sessions = status === 'done' ? 1 : 0;
    const prev = totals.get(goalId);
    if (prev) {
      prev.total_minutes += minutes;
      prev.total_sessions += sessions;
    } else {
      totals.set(goalId, { total_minutes: minutes, total_sessions: sessions });
    }
  }
  return totals;
}

/** List all active time block templates from the global catalog. */
export async function listBlockTemplates(db: DbAdapter): Promise<BlockTemplate[]> {
  const res = await db.query(
    `SELECT id, user_id, title, area_id, is_rest, goal_id, color, sort_order, updated_at, deleted_at, sync_state
     FROM block_templates WHERE deleted_at IS NULL ORDER BY sort_order ASC, title ASC`,
  );
  return res.rows.map(mapBlockTemplate);
}

/** Count how many active mode_blocks reference each time block template id. */
export async function countModeBlocksByTemplate(db: DbAdapter): Promise<Map<string, number>> {
  const res = await db.query(
    `SELECT template_id, COUNT(*) FROM mode_blocks
     WHERE deleted_at IS NULL AND template_id IS NOT NULL
     GROUP BY template_id`,
  );
  const counts = new Map<string, number>();
  for (const row of res.rows) {
    const id = asString(row[0]);
    if (id) counts.set(id, asNumber(row[1], 0));
  }
  return counts;
}

export interface BlockTemplateInput {
  title: string;
  areaId: string;
  isRest: boolean;
  goalId?: string | null;
  color?: BlockColor;
}

/** Create a reusable time block template in the global catalog. */
export async function createBlockTemplate(
  db: DbAdapter,
  input: BlockTemplateInput,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<BlockTemplate> {
  const cleanTitle = input.title.trim();
  if (!cleanTitle) {
    throw new Error('Time block title cannot be empty.');
  }
  const areaRes = await db.query(
    `SELECT id FROM goal_areas WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [input.areaId],
  );
  if (!areaRes.rows[0]) {
    throw new Error(`Goal area not found: "${input.areaId}"`);
  }
  const maxSortRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM block_templates WHERE deleted_at IS NULL`,
  );
  const tpl: BlockTemplate = {
    id: nextId(),
    user_id: userId,
    title: cleanTitle,
    area_id: input.areaId,
    is_rest: input.isRest,
    goal_id: input.goalId?.trim() || null,
    color: normalizeBlockColor(input.color),
    sort_order: asNumber(maxSortRes.rows[0]?.[0], -1) + 1,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  await db.transaction([
    {
      sql: `INSERT INTO block_templates (id, user_id, title, area_id, is_rest, goal_id, color, sort_order, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending')`,
      params: [
        tpl.id,
        tpl.user_id,
        tpl.title,
        tpl.area_id,
        Number(tpl.is_rest),
        tpl.goal_id,
        tpl.color,
        tpl.sort_order,
        tpl.updated_at,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
  return tpl;
}

/**
 * Update a reusable time block template and propagate title, derived category, color, and goal_id
 * to all active `mode_blocks` referencing it (without altering past `day_blocks`).
 */
export async function updateBlockTemplate(
  db: DbAdapter,
  templateId: string,
  input: BlockTemplateInput,
  nowMs: number,
): Promise<void> {
  const cleanTitle = input.title.trim();
  if (!cleanTitle) {
    throw new Error('Time block title cannot be empty.');
  }
  const [tplRes, areaRes] = await Promise.all([
    db.query(`SELECT id FROM block_templates WHERE id = ? AND deleted_at IS NULL LIMIT 1`, [
      templateId,
    ]),
    db.query(`SELECT name FROM goal_areas WHERE id = ? AND deleted_at IS NULL LIMIT 1`, [
      input.areaId,
    ]),
  ]);
  if (!tplRes.rows[0]) {
    throw new Error(`Time block template not found: "${templateId}"`);
  }
  if (!areaRes.rows[0]) {
    throw new Error(`Goal area not found: "${input.areaId}"`);
  }
  const areaName = asString(areaRes.rows[0][0]);
  const derivedCategory = categoryFromAreaAndRest(areaName, input.isRest);
  const goalId = input.goalId?.trim() || null;
  const color = normalizeBlockColor(input.color);

  await db.transaction([
    {
      sql: `UPDATE block_templates
            SET title = ?, area_id = ?, is_rest = ?, goal_id = ?, color = ?,
                updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [cleanTitle, input.areaId, Number(input.isRest), goalId, color, nowMs, templateId],
    },
    {
      sql: `UPDATE mode_blocks
            SET title = ?, category = ?, goal_id = ?, color = ?,
                updated_at = ?, sync_state = 'pending'
            WHERE template_id = ? AND deleted_at IS NULL`,
      params: [cleanTitle, derivedCategory, goalId, color, nowMs, templateId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Soft-delete a time block template only when zero active mode_blocks reference it. */
export async function deleteBlockTemplate(
  db: DbAdapter,
  templateId: string,
  nowMs: number,
): Promise<void> {
  const countRes = await db.query(
    `SELECT COUNT(*) FROM mode_blocks WHERE template_id = ? AND deleted_at IS NULL`,
    [templateId],
  );
  const blockCount = asNumber(countRes.rows[0]?.[0], 0);
  if (blockCount > 0) {
    throw new TemplateInUseError(blockCount);
  }
  await db.transaction([
    {
      sql: `UPDATE block_templates
            SET deleted_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, templateId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** List all active template blocks across all Day Modes. */
export async function listAllModeBlocks(db: DbAdapter): Promise<ModeBlock[]> {
  const res = await db.query(
    `SELECT id, user_id, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state
     FROM mode_blocks WHERE deleted_at IS NULL ORDER BY start_minute ASC, sort_order ASC`,
  );
  return res.rows.map(mapModeBlock);
}

export interface GoalInput {
  title: string;
  areaId?: string;
  area: GoalArea;
  targetUnit: GoalTargetUnit;
  weeklyTarget: number;
  targetDate?: string | null;
}

async function resolveGoalAreaForWrite(
  db: DbAdapter,
  input: Pick<GoalInput, 'areaId' | 'area'>,
  nowMs: number,
  nextId: IdGenerator,
  userId: string | null,
): Promise<{ areaId: string; areaName: string; createCommand?: SQLCommand }> {
  if (input.areaId && input.areaId.trim().length > 0) {
    const res = await db.query(
      `SELECT id, name FROM goal_areas WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [input.areaId.trim()],
    );
    if (!res.rows[0]) {
      throw new Error(`Goal area not found: "${input.areaId}"`);
    }
    return { areaId: asString(res.rows[0][0]), areaName: asString(res.rows[0][1]) };
  }

  const rawArea = input.area.trim();
  const matchedStarter = DEFAULT_GOAL_AREA_KEYS.find((k) => k === rawArea.toLowerCase());
  const displayName = matchedStarter
    ? DEFAULT_GOAL_AREA_LABELS[matchedStarter]
    : rawArea || DEFAULT_GOAL_AREA_LABELS.personal;

  const byName = await db.query(
    `SELECT id, name FROM goal_areas WHERE deleted_at IS NULL AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1`,
    [displayName],
  );
  if (byName.rows[0]) {
    return { areaId: asString(byName.rows[0][0]), areaName: asString(byName.rows[0][1]) };
  }

  const maxSortRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM goal_areas WHERE deleted_at IS NULL`,
  );
  const newAreaId = nextId();
  return {
    areaId: newAreaId,
    areaName: displayName,
    createCommand: {
      sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, NULL, 'pending')`,
      params: [newAreaId, userId, displayName, asNumber(maxSortRes.rows[0]?.[0], -1) + 1, nowMs],
    },
  };
}

/** Create a new SMART goal with a weekly commitment and optional deadline. */
export async function createGoal(
  db: DbAdapter,
  input: GoalInput,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<Goal> {
  const checkedDate = normalizeOptionalDateKey(input.targetDate);
  if (!checkedDate.ok) {
    throw new Error(`Invalid goal target date: "${input.targetDate}"`);
  }
  const resolved = await resolveGoalAreaForWrite(db, input, nowMs, nextId, userId);
  const maxSortRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM goals WHERE deleted_at IS NULL`,
  );
  const sortOrder = asNumber(maxSortRes.rows[0]?.[0], -1) + 1;
  const normalizedTarget =
    input.targetUnit === 'sessions'
      ? Math.max(1, Math.min(7, Math.round(input.weeklyTarget)))
      : Math.max(1, Math.round(input.weeklyTarget));
  const goal: Goal = {
    id: nextId(),
    user_id: userId,
    title: input.title,
    area_id: resolved.areaId,
    area: resolved.areaName,
    target_unit: input.targetUnit,
    weekly_target: normalizedTarget,
    target_date: checkedDate.value,
    completed_at: null,
    sort_order: sortOrder,
    archived: false,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  const commands: SQLCommand[] = [];
  if (resolved.createCommand) commands.push(resolved.createCommand);
  commands.push(
    {
      sql: `INSERT INTO goals (id, user_id, title, area_id, area, target_unit, weekly_target, target_date, completed_at, sort_order, archived, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, NULL, 'pending')`,
      params: [
        goal.id,
        goal.user_id,
        goal.title,
        goal.area_id,
        goal.area,
        goal.target_unit,
        goal.weekly_target,
        goal.target_date,
        goal.sort_order,
        goal.updated_at,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  );
  await db.transaction(commands);
  return goal;
}

/** Update an existing goal's configuration, deadline, or archived status. */
export async function updateGoal(
  db: DbAdapter,
  goalId: string,
  input: GoalInput & { archived: boolean },
  nowMs: number,
): Promise<void> {
  const checkedDate = normalizeOptionalDateKey(input.targetDate);
  if (!checkedDate.ok) {
    throw new Error(`Invalid goal target date: "${input.targetDate}"`);
  }
  const existing = await db.query(
    `SELECT user_id FROM goals WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [goalId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Goal not found: "${goalId}"`);
  }
  const ownerId = asNullableString(existing.rows[0][0]);
  const resolved = await resolveGoalAreaForWrite(db, input, nowMs, defaultIdGenerator, ownerId);
  const commands: SQLCommand[] = [];
  if (resolved.createCommand) commands.push(resolved.createCommand);
  commands.push(
    {
      sql: `UPDATE goals
            SET title = ?, area_id = ?, area = ?, target_unit = ?, weekly_target = ?, target_date = ?, archived = ?,
                updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [
        input.title,
        resolved.areaId,
        resolved.areaName,
        input.targetUnit,
        input.targetUnit === 'sessions'
          ? Math.max(1, Math.min(7, Math.round(input.weeklyTarget)))
          : Math.max(1, Math.round(input.weeklyTarget)),
        checkedDate.value,
        Number(input.archived),
        nowMs,
        goalId,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  );
  await db.transaction(commands);
}

/** Mark a goal completed (storing `completed_at`) or reopen it (clearing `completed_at`). */
export async function setGoalCompleted(
  db: DbAdapter,
  goalId: string,
  completed: boolean,
  nowMs: number,
): Promise<void> {
  const existing = await db.query(
    `SELECT 1 FROM goals WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [goalId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Goal not found: "${goalId}"`);
  }
  await db.transaction([
    {
      sql: `UPDATE goals
            SET completed_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [completed ? nowMs : null, nowMs, goalId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Archive a goal by ID without touching or validating unrelated draft fields. */
export async function archiveGoalById(
  db: DbAdapter,
  goalId: string,
  nowMs: number,
): Promise<void> {
  const existing = await db.query(
    `SELECT 1 FROM goals WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [goalId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Goal not found: "${goalId}"`);
  }
  await db.transaction([
    {
      sql: `UPDATE goals
            SET archived = 1, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, goalId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/**
 * Soft-delete a goal and unlink `goal_id = NULL` from any active blocks/templates referencing it
 * (preserving historical time blocks while freeing the goal area if no other goal/template uses it).
 */
export async function deleteGoalById(
  db: DbAdapter,
  goalId: string,
  nowMs: number,
): Promise<void> {
  const existing = await db.query(
    `SELECT 1 FROM goals WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [goalId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Goal not found: "${goalId}"`);
  }
  await db.transaction([
    {
      sql: `UPDATE day_blocks
            SET goal_id = NULL, updated_at = ?, sync_state = 'pending'
            WHERE goal_id = ? AND deleted_at IS NULL`,
      params: [nowMs, goalId],
    },
    {
      sql: `UPDATE mode_blocks
            SET goal_id = NULL, updated_at = ?, sync_state = 'pending'
            WHERE goal_id = ? AND deleted_at IS NULL`,
      params: [nowMs, goalId],
    },
    {
      sql: `UPDATE block_templates
            SET goal_id = NULL, updated_at = ?, sync_state = 'pending'
            WHERE goal_id = ? AND deleted_at IS NULL`,
      params: [nowMs, goalId],
    },
    {
      sql: `UPDATE goals
            SET deleted_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, goalId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Atomically reorder active (non-archived, non-completed) goals by moving `sourceGoalId` to `targetGoalId`'s position. */
export async function reorderGoals(
  db: DbAdapter,
  sourceGoalId: string,
  targetGoalId: string,
  nowMs: number,
): Promise<void> {
  const active = (await listGoals(db)).filter((g) => !g.archived && g.completed_at === null);
  const currentIds = active.map((g) => g.id);
  const nextIds = moveIdToTarget(currentIds, sourceGoalId, targetGoalId);
  if (nextIds.every((id, idx) => id === currentIds[idx])) return;

  const currentSortById = new Map(active.map((g) => [g.id, g.sort_order]));
  const commands: SQLCommand[] = [];
  nextIds.forEach((id, idx) => {
    if (currentSortById.get(id) !== idx) {
      commands.push({
        sql: `UPDATE goals
              SET sort_order = ?, updated_at = ?, sync_state = 'pending'
              WHERE id = ? AND deleted_at IS NULL`,
        params: [idx, nowMs, id],
      });
    }
  });
  if (commands.length === 0) return;
  commands.push(MARK_GUEST_DIRTY_CMD);
  await db.transaction(commands);
}

export interface DayModeInput {
  name: string;
  shutdownMinute: number;
  weekdays: number[];
}

async function buildClearWeekdayConflictsCommands(
  db: DbAdapter,
  assignedWeekdays: number[],
  excludeModeId: string | null,
  nowMs: number,
): Promise<SQLCommand[]> {
  if (assignedWeekdays.length === 0) return [];
  const taken = new Set(assignedWeekdays);
  const existingModes = await listDayModes(db);
  const commands: SQLCommand[] = [];
  for (const mode of existingModes) {
    if (excludeModeId && mode.id === excludeModeId) continue;
    const filtered = mode.weekdays.filter((w) => !taken.has(w));
    if (filtered.length !== mode.weekdays.length) {
      commands.push({
        sql: `UPDATE day_modes
              SET weekdays_json = ?, updated_at = ?, sync_state = 'pending'
              WHERE id = ? AND deleted_at IS NULL`,
        params: [JSON.stringify(filtered), nowMs, mode.id],
      });
    }
  }
  return commands;
}

/** Create a new reusable Day Mode template. */
export async function createDayMode(
  db: DbAdapter,
  input: DayModeInput,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<DayMode> {
  const maxRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM day_modes WHERE deleted_at IS NULL`,
  );
  const sortOrder = asNumber(maxRes.rows[0]?.[0], -1) + 1;
  const conflictCommands = await buildClearWeekdayConflictsCommands(db, input.weekdays, null, nowMs);
  const mode: DayMode = {
    id: nextId(),
    user_id: userId,
    name: input.name,
    shutdown_minute: input.shutdownMinute,
    weekdays: input.weekdays,
    is_default: false,
    sort_order: sortOrder,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  await db.transaction([
    ...conflictCommands,
    {
      sql: `INSERT INTO day_modes (id, user_id, name, shutdown_minute, weekdays_json, is_default, sort_order, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL, 'pending')`,
      params: [
        mode.id,
        mode.user_id,
        mode.name,
        mode.shutdown_minute,
        JSON.stringify(mode.weekdays),
        mode.sort_order,
        mode.updated_at,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
  return mode;
}

/** Update a Day Mode's name, shutdown time, and default weekday assignments. */
export async function updateDayMode(
  db: DbAdapter,
  modeId: string,
  input: DayModeInput,
  nowMs: number,
): Promise<void> {
  const existing = await db.query(
    `SELECT 1 FROM day_modes WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [modeId],
  );
  if (!existing.rows[0]) {
    throw new Error(`DayMode not found: "${modeId}"`);
  }
  const conflictCommands = await buildClearWeekdayConflictsCommands(db, input.weekdays, modeId, nowMs);
  await db.transaction([
    ...conflictCommands,
    {
      sql: `UPDATE day_modes
            SET name = ?, shutdown_minute = ?, weekdays_json = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [input.name, input.shutdownMinute, JSON.stringify(input.weekdays), nowMs, modeId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

export class LastModeError extends Error {
  constructor() {
    super('Cannot delete the last remaining Day Mode.');
    this.name = 'LastModeError';
  }
}

/**
 * Soft-delete a Day Mode and all of its active `mode_blocks` (freeing catalog time blocks).
 * Promotes the next active mode if the deleted mode was default, keeps historical
 * `day_instances`/`day_blocks` intact, and refuses deleting the last remaining mode.
 */
export async function deleteDayMode(
  db: DbAdapter,
  modeId: string,
  nowMs: number,
): Promise<void> {
  const modes = await listDayModes(db);
  const target = modes.find((m) => m.id === modeId);
  if (!target) {
    throw new Error(`DayMode not found: "${modeId}"`);
  }
  if (modes.length <= 1) {
    throw new LastModeError();
  }

  const commands: SQLCommand[] = [
    {
      sql: `UPDATE mode_blocks
            SET deleted_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE mode_id = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, modeId],
    },
    {
      sql: `UPDATE day_modes
            SET deleted_at = ?, is_default = 0, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, modeId],
    },
  ];

  if (target.is_default) {
    const replacement = modes.find((m) => m.id !== modeId)!;
    commands.push({
      sql: `UPDATE day_modes
            SET is_default = 1, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, replacement.id],
    });
  }

  commands.push(MARK_GUEST_DIRTY_CMD);
  await db.transaction(commands);
}

export interface ModeBlockInput {
  modeId: string;
  templateId?: string | null;
  title: string;
  category: BlockCategory;
  color?: BlockColor;
  startMinute: number;
  endMinute: number;
  goalId: string | null;
}

/** Add a template block to a Day Mode. When `templateId` is provided, derives title/category/color from the catalog (goal_id always null). */
export async function addModeBlock(
  db: DbAdapter,
  input: ModeBlockInput,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<ModeBlock> {
  if (
    input.startMinute < 0 ||
    input.startMinute >= 1440 ||
    input.endMinute <= input.startMinute ||
    input.endMinute > 1440
  ) {
    throw new Error('End time must be after start time within the same day.');
  }
  const existingBlocks = await listModeBlocks(db, input.modeId);
  const conflict = findOverlappingBlock(existingBlocks, input.startMinute, input.endMinute);
  if (conflict) {
    throw new BlockOverlapError(conflict.title, conflict.start_minute, conflict.end_minute);
  }

  let templateId = input.templateId?.trim() || null;
  let title = input.title;
  let category = input.category;
  let color = normalizeBlockColor(input.color);
  let goalId = input.goalId;

  if (templateId) {
    const tplRes = await db.query(
      `SELECT bt.id, bt.title, bt.is_rest, bt.color, ga.name
       FROM block_templates bt
       JOIN goal_areas ga ON ga.id = bt.area_id
       WHERE bt.id = ? AND bt.deleted_at IS NULL
       LIMIT 1`,
      [templateId],
    );
    if (!tplRes.rows[0]) {
      throw new Error(`Time block template not found: "${templateId}"`);
    }
    templateId = asString(tplRes.rows[0][0]);
    title = asString(tplRes.rows[0][1]);
    category = categoryFromAreaAndRest(asString(tplRes.rows[0][4]), asBool(tplRes.rows[0][2]));
    color = normalizeBlockColor(tplRes.rows[0][3]);
    goalId = null;
  }

  const maxRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM mode_blocks WHERE mode_id = ? AND deleted_at IS NULL`,
    [input.modeId],
  );
  const sortOrder = asNumber(maxRes.rows[0]?.[0], -1) + 1;
  const block: ModeBlock = {
    id: nextId(),
    user_id: userId,
    mode_id: input.modeId,
    template_id: templateId,
    title,
    category,
    color,
    start_minute: input.startMinute,
    end_minute: input.endMinute,
    goal_id: goalId,
    sort_order: sortOrder,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  await db.transaction([
    {
      sql: `INSERT INTO mode_blocks (id, user_id, mode_id, template_id, title, category, color, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending')`,
      params: [
        block.id,
        block.user_id,
        block.mode_id,
        block.template_id,
        block.title,
        block.category,
        block.color,
        block.start_minute,
        block.end_minute,
        block.goal_id,
        block.sort_order,
        block.updated_at,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
  return block;
}

/** Update ONLY the start/end minutes of an existing template block in a Day Mode. */
export async function updateModeBlockTime(
  db: DbAdapter,
  modeBlockId: string,
  startMinute: number,
  endMinute: number,
  nowMs: number,
): Promise<void> {
  if (startMinute < 0 || startMinute >= 1440 || endMinute <= startMinute || endMinute > 1440) {
    throw new Error('End time must be after start time within the same day.');
  }
  const existing = await db.query(
    `SELECT mode_id FROM mode_blocks WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [modeBlockId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Template block not found: "${modeBlockId}"`);
  }
  const modeId = asString(existing.rows[0][0]);
  const modeBlocks = await listModeBlocks(db, modeId);
  const conflict = findOverlappingBlock(modeBlocks, startMinute, endMinute, modeBlockId);
  if (conflict) {
    throw new BlockOverlapError(conflict.title, conflict.start_minute, conflict.end_minute);
  }
  await db.transaction([
    {
      sql: `UPDATE mode_blocks
            SET start_minute = ?, end_minute = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [startMinute, endMinute, nowMs, modeBlockId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Update an existing template block in a Day Mode. Rejects intervals that overlap other blocks in the same mode. */
export async function updateModeBlock(
  db: DbAdapter,
  modeBlockId: string,
  input: Omit<ModeBlockInput, 'modeId'>,
  nowMs: number,
): Promise<void> {
  if (
    input.startMinute < 0 ||
    input.startMinute >= 1440 ||
    input.endMinute <= input.startMinute ||
    input.endMinute > 1440
  ) {
    throw new Error('End time must be after start time within the same day.');
  }
  const existing = await db.query(
    `SELECT mode_id FROM mode_blocks WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [modeBlockId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Template block not found: "${modeBlockId}"`);
  }
  const modeId = asString(existing.rows[0][0]);
  const modeBlocks = await listModeBlocks(db, modeId);
  const conflict = findOverlappingBlock(
    modeBlocks,
    input.startMinute,
    input.endMinute,
    modeBlockId,
  );
  if (conflict) {
    throw new BlockOverlapError(conflict.title, conflict.start_minute, conflict.end_minute);
  }
  await db.transaction([
    {
      sql: `UPDATE mode_blocks
            SET title = ?, category = ?, start_minute = ?, end_minute = ?, goal_id = ?,
                updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [
        input.title,
        input.category,
        input.startMinute,
        input.endMinute,
        input.goalId,
        nowMs,
        modeBlockId,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Soft-delete a template block from a Day Mode without altering materialized day_blocks. */
export async function deleteModeBlock(
  db: DbAdapter,
  modeBlockId: string,
  nowMs: number,
): Promise<void> {
  await db.transaction([
    {
      sql: `UPDATE mode_blocks
            SET deleted_at = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, nowMs, modeBlockId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Create a lightweight unscheduled daily habit. */
export async function createHabit(
  db: DbAdapter,
  title: string,
  weeklyTargetDays: number,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<Habit> {
  const maxRes = await db.query(
    `SELECT COALESCE(MAX(sort_order), -1) FROM habits WHERE deleted_at IS NULL`,
  );
  const sortOrder = asNumber(maxRes.rows[0]?.[0], -1) + 1;
  const habit: Habit = {
    id: nextId(),
    user_id: userId,
    title,
    weekly_target_days: Math.max(1, Math.min(7, Math.round(weeklyTargetDays))),
    sort_order: sortOrder,
    archived: false,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  await db.transaction([
    {
      sql: `INSERT INTO habits (id, user_id, title, weekly_target_days, sort_order, archived, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, 0, ?, NULL, 'pending')`,
      params: [
        habit.id,
        habit.user_id,
        habit.title,
        habit.weekly_target_days,
        habit.sort_order,
        habit.updated_at,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
  return habit;
}

/** Update an existing daily habit's title and clamped weekly target days (1..7). */
export async function updateHabit(
  db: DbAdapter,
  habitId: string,
  title: string,
  weeklyTargetDays: number,
  nowMs: number,
): Promise<void> {
  const cleanTitle = title.trim();
  if (!cleanTitle) {
    throw new Error('Habit title cannot be empty.');
  }
  const existing = await db.query(
    `SELECT id FROM habits WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [habitId],
  );
  if (!existing.rows[0]) {
    throw new Error(`Habit not found: "${habitId}"`);
  }
  const clamped = Math.max(1, Math.min(7, Math.round(weeklyTargetDays)));
  await db.transaction([
    {
      sql: `UPDATE habits
            SET title = ?, weekly_target_days = ?, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [cleanTitle, clamped, nowMs, habitId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Archive a daily habit while retaining historical habit logs. */
export async function archiveHabit(
  db: DbAdapter,
  habitId: string,
  nowMs: number,
): Promise<void> {
  await db.transaction([
    {
      sql: `UPDATE habits
            SET archived = 1, updated_at = ?, sync_state = 'pending'
            WHERE id = ? AND deleted_at IS NULL`,
      params: [nowMs, habitId],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
}

/** Atomically reorder active (non-archived) habits by moving `sourceHabitId` to `targetHabitId`'s position. */
export async function reorderHabits(
  db: DbAdapter,
  sourceHabitId: string,
  targetHabitId: string,
  nowMs: number,
): Promise<void> {
  const active = (await listHabits(db)).filter((h) => !h.archived);
  const currentIds = active.map((h) => h.id);
  const nextIds = moveIdToTarget(currentIds, sourceHabitId, targetHabitId);
  if (nextIds.every((id, idx) => id === currentIds[idx])) return;

  const currentSortById = new Map(active.map((h) => [h.id, h.sort_order]));
  const commands: SQLCommand[] = [];
  nextIds.forEach((id, idx) => {
    if (currentSortById.get(id) !== idx) {
      commands.push({
        sql: `UPDATE habits
              SET sort_order = ?, updated_at = ?, sync_state = 'pending'
              WHERE id = ? AND deleted_at IS NULL`,
        params: [idx, nowMs, id],
      });
    }
  });
  if (commands.length === 0) return;
  commands.push(MARK_GUEST_DIRTY_CMD);
  await db.transaction(commands);
}

/** Load an existing weekly Kaizen review for a Monday YYYY-MM-DD key. */
export async function getKaizenReview(
  db: DbAdapter,
  weekStartKey: string,
): Promise<KaizenReview | null> {
  const res = await db.query(
    `SELECT id, user_id, week_start_key, keep_note, adjust_note, completed_at, updated_at, deleted_at, sync_state
     FROM kaizen_reviews WHERE week_start_key = ? AND deleted_at IS NULL LIMIT 1`,
    [weekStartKey],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    week_start_key: asString(row[2]),
    keep_note: asString(row[3]),
    adjust_note: asString(row[4]),
    completed_at: asNullableNumber(row[5]),
    updated_at: asNumber(row[6]),
    deleted_at: asNullableNumber(row[7]),
    sync_state: asString(row[8], 'pending') as SyncState,
  };
}

/** Upsert weekly Kaizen Keep/Adjust reflection notes by `week_start_key`. */
export async function saveKaizenReview(
  db: DbAdapter,
  weekStartKey: string,
  keepNote: string,
  adjustNote: string,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
  userId: string | null = null,
): Promise<KaizenReview> {
  const existingRes = await db.query(
    `SELECT id, user_id, week_start_key, keep_note, adjust_note, completed_at, updated_at, deleted_at, sync_state
     FROM kaizen_reviews WHERE week_start_key = ? LIMIT 1`,
    [weekStartKey],
  );
  if (existingRes.rows[0]) {
    const row = existingRes.rows[0];
    const existingId = asString(row[0]);
    const existingUserId = asNullableString(row[1]) ?? userId;
    await db.transaction([
      {
        sql: `UPDATE kaizen_reviews
              SET user_id = COALESCE(user_id, ?), keep_note = ?, adjust_note = ?, completed_at = ?,
                  updated_at = ?, deleted_at = NULL, sync_state = 'pending'
              WHERE id = ?`,
        params: [userId, keepNote, adjustNote, nowMs, nowMs, existingId],
      },
      MARK_GUEST_DIRTY_CMD,
    ]);
    return {
      id: existingId,
      user_id: existingUserId,
      week_start_key: weekStartKey,
      keep_note: keepNote,
      adjust_note: adjustNote,
      completed_at: nowMs,
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    };
  }

  const review: KaizenReview = {
    id: nextId(),
    user_id: userId,
    week_start_key: weekStartKey,
    keep_note: keepNote,
    adjust_note: adjustNote,
    completed_at: nowMs,
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
  await db.transaction([
    {
      sql: `INSERT INTO kaizen_reviews (id, user_id, week_start_key, keep_note, adjust_note, completed_at, updated_at, deleted_at, sync_state)
            VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending')`,
      params: [
        review.id,
        review.user_id,
        review.week_start_key,
        review.keep_note,
        review.adjust_note,
        review.completed_at,
        review.updated_at,
      ],
    },
    MARK_GUEST_DIRTY_CMD,
  ]);
  return review;
}
