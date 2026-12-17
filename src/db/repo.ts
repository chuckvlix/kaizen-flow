import type { SQLCommand, SQLValue } from '../../app.contract.d.ts';
import { blockDurationMinutes, getIsoWeekDates } from '../domain/dates.ts';
import { computeWeeklyKaizenSummary } from '../domain/kaizen.ts';
import {
  createDayInstance,
  materializeDayBlocks,
  planModeSwitch,
  planMoveBlockToDate,
  selectModeForDate,
} from '../domain/schedule.ts';
import { buildStarterSeed } from '../domain/seed.ts';
import type {
  BlockCategory,
  BlockStatus,
  DayBlock,
  DayInstance,
  DayMode,
  FrictionTag,
  Goal,
  GoalArea,
  GoalMilestone,
  GoalTargetUnit,
  Habit,
  HabitLog,
  IdGenerator,
  ModeBlock,
  SyncState,
  WeeklyKaizenSummary,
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

function mapModeBlock(row: SQLValue[]): ModeBlock {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    mode_id: asString(row[2]),
    title: asString(row[3]),
    category: asString(row[4]) as BlockCategory,
    start_minute: asNumber(row[5]),
    end_minute: asNumber(row[6]),
    goal_id: asNullableString(row[7]),
    sort_order: asNumber(row[8]),
    updated_at: asNumber(row[9]),
    deleted_at: asNullableNumber(row[10]),
    sync_state: asString(row[11], 'pending') as SyncState,
  };
}

function mapGoal(row: SQLValue[]): Goal {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    title: asString(row[2]),
    area: asString(row[3]) as GoalArea,
    target_unit: asString(row[4]) as GoalTargetUnit,
    weekly_target: asNumber(row[5]),
    has_milestones: asBool(row[6]),
    archived: asBool(row[7]),
    updated_at: asNumber(row[8]),
    deleted_at: asNullableNumber(row[9]),
    sync_state: asString(row[10], 'pending') as SyncState,
  };
}

function mapGoalMilestone(row: SQLValue[]): GoalMilestone {
  return {
    id: asString(row[0]),
    user_id: asNullableString(row[1]),
    goal_id: asString(row[2]),
    title: asString(row[3]),
    sort_order: asNumber(row[4]),
    completed_at: asNullableNumber(row[5]),
    updated_at: asNumber(row[6]),
    deleted_at: asNullableNumber(row[7]),
    sync_state: asString(row[8], 'pending') as SyncState,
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
    start_minute: asNumber(row[7]),
    end_minute: asNumber(row[8]),
    status: asString(row[9], 'planned') as BlockStatus,
    actual_minutes: asNumber(row[10]),
    moved_to_date: asNullableString(row[11]),
    is_overtime: asBool(row[12]),
    friction_tag: asNullableString(row[13]) as FrictionTag | null,
    friction_note: asString(row[14]),
    updated_at: asNumber(row[15]),
    deleted_at: asNullableNumber(row[16]),
    sync_state: asString(row[17], 'pending') as SyncState,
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
      (id, user_id, date_key, source_mode_block_id, goal_id, title, category, start_minute, end_minute,
       status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      b.id,
      b.user_id,
      b.date_key,
      b.source_mode_block_id,
      b.goal_id,
      b.title,
      b.category,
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

/** Seed starter Day Modes, Goals, Milestones, and Habits once when the database is empty. */
export async function ensureSeeded(
  db: DbAdapter,
  nowMs: number,
  nextId: IdGenerator = defaultIdGenerator,
): Promise<boolean> {
  const existing = await db.query('SELECT COUNT(*) FROM day_modes');
  if (asNumber(existing.rows[0]?.[0]) > 0) return false;

  const seed = buildStarterSeed(nowMs, nextId);
  const commands: SQLCommand[] = [];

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
        (id, user_id, title, area, target_unit, weekly_target, has_milestones, archived, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        g.id,
        g.user_id,
        g.title,
        g.area,
        g.target_unit,
        g.weekly_target,
        Number(g.has_milestones),
        Number(g.archived),
        g.updated_at,
        g.deleted_at,
        g.sync_state,
      ],
    });
  }

  for (const mb of seed.modeBlocks) {
    commands.push({
      sql: `INSERT INTO mode_blocks
        (id, user_id, mode_id, title, category, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        mb.id,
        mb.user_id,
        mb.mode_id,
        mb.title,
        mb.category,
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

  for (const ms of seed.goalMilestones) {
    commands.push({
      sql: `INSERT INTO goal_milestones
        (id, user_id, goal_id, title, sort_order, completed_at, updated_at, deleted_at, sync_state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        ms.id,
        ms.user_id,
        ms.goal_id,
        ms.title,
        ms.sort_order,
        ms.completed_at,
        ms.updated_at,
        ms.deleted_at,
        ms.sync_state,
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

  await db.transaction(commands);
  return true;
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
    `SELECT id, user_id, mode_id, title, category, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state
     FROM mode_blocks WHERE mode_id = ? AND deleted_at IS NULL ORDER BY start_minute ASC, sort_order ASC`,
    [modeId],
  );
  return res.rows.map(mapModeBlock);
}

export async function listGoals(db: DbAdapter): Promise<Goal[]> {
  const res = await db.query(
    `SELECT id, user_id, title, area, target_unit, weekly_target, has_milestones, archived, updated_at, deleted_at, sync_state
     FROM goals WHERE deleted_at IS NULL`,
  );
  return res.rows.map(mapGoal);
}

export async function listGoalMilestones(db: DbAdapter): Promise<GoalMilestone[]> {
  const res = await db.query(
    `SELECT id, user_id, goal_id, title, sort_order, completed_at, updated_at, deleted_at, sync_state
     FROM goal_milestones WHERE deleted_at IS NULL ORDER BY sort_order ASC`,
  );
  return res.rows.map(mapGoalMilestone);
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
    `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, start_minute, end_minute,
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
    const modes = await listDayModes(db);
    const chosenMode = selectModeForDate(modes, dateKey);
    const modeBlocks = chosenMode ? await listModeBlocks(db, chosenMode.id) : [];

    instance = createDayInstance(dateKey, chosenMode, nowMs, nextId, userId);
    const blocks = materializeDayBlocks(modeBlocks, dateKey, nowMs, nextId, userId);

    const commands: SQLCommand[] = [insertDayInstanceCommand(instance)];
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

  await db.transaction(commands);
}

/** Update a scheduled block's manual status, actual minutes, and optional Kaizen friction tag. */
export async function updateBlockStatus(
  db: DbAdapter,
  blockId: string,
  status: BlockStatus,
  actualMinutes: number | null,
  frictionTag: FrictionTag | null,
  frictionNote: string,
  nowMs: number,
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

  await db.execute(
    `UPDATE day_blocks
     SET status = ?, actual_minutes = ?, friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
     WHERE id = ?`,
    [status, resolvedActual, frictionTag, frictionNote, nowMs, blockId],
  );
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
  const res = await db.execute(
    `UPDATE day_blocks
     SET start_minute = ?, end_minute = ?, friction_tag = ?, friction_note = ?, updated_at = ?, sync_state = 'pending'
     WHERE id = ? AND deleted_at IS NULL`,
    [startMinute, endMinute, frictionTag, frictionNote, nowMs, blockId],
  );
  if (res.changes === 0) {
    throw new Error(`DayBlock not found: "${blockId}"`);
  }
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
): Promise<DayBlock> {
  const res = await db.query(
    `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, start_minute, end_minute,
            status, actual_minutes, moved_to_date, is_overtime, friction_tag, friction_note, updated_at, deleted_at, sync_state
     FROM day_blocks WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [blockId],
  );
  if (!res.rows[0]) {
    throw new Error(`DayBlock not found: "${blockId}"`);
  }
  const sourceBlock = mapDayBlock(res.rows[0]);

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
  );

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
  ]);

  return createdTarget;
}

export interface AddAdHocBlockInput {
  dateKey: string;
  title: string;
  category: BlockCategory;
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
  await getOrCreateDaySchedule(db, input.dateKey, nowMs, nextId, input.userId ?? null);

  const block: DayBlock = {
    id: nextId(),
    user_id: input.userId ?? null,
    date_key: input.dateKey,
    source_mode_block_id: null,
    goal_id: input.goalId,
    title: input.title,
    category: input.category,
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

  await db.transaction([insertDayBlockCommand(block)]);
  return block;
}

/** Mark the guided end-of-day shutdown as completed for a specific date. */
export async function completeDayShutdown(
  db: DbAdapter,
  dateKey: string,
  nowMs: number,
): Promise<void> {
  await db.execute(
    `UPDATE day_instances
     SET shutdown_completed_at = ?, updated_at = ?, sync_state = 'pending'
     WHERE date_key = ? AND deleted_at IS NULL`,
    [nowMs, nowMs, dateKey],
  );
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
    await db.execute(
      `UPDATE habit_logs
       SET completed = ?, deleted_at = NULL, updated_at = ?, sync_state = 'pending'
       WHERE id = ?`,
      [Number(completed), nowMs, logId],
    );
    return;
  }

  await db.execute(
    `INSERT INTO habit_logs (id, user_id, habit_id, date_key, completed, updated_at, deleted_at, sync_state)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'pending')`,
    [nextId(), userId, habitId, dateKey, Number(completed), nowMs],
  );
}

/** Load and aggregate weekly Goal, Habit, Overtime, and Kaizen friction metrics for an ISO week. */
export async function getWeeklyOverview(
  db: DbAdapter,
  weekStartKey: string,
): Promise<WeeklyKaizenSummary> {
  const dates = getIsoWeekDates(weekStartKey);
  const startKey = dates[0];
  const endKey = dates[dates.length - 1];

  const [goals, milestones, habits, blockRows, habitLogRows] = await Promise.all([
    listGoals(db),
    listGoalMilestones(db),
    listHabits(db),
    db.query(
      `SELECT id, user_id, date_key, source_mode_block_id, goal_id, title, category, start_minute, end_minute,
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
    milestones,
    habits,
    blockRows.rows.map(mapDayBlock),
    habitLogRows.rows.map(mapHabitLog),
  );
}
