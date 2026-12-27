import { Database as BunSqlite } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { SQLCommand, SQLExecution, SQLRows, SQLValue, Store } from '../app.contract.d.ts';
import {
  addAdHocBlock,
  addModeBlock,
  archiveGoalById,
  archiveHabit,
  AreaInUseError,
  BlockOverlapError,
  completeDayShutdown,
  countGoalsByArea,
  countModeBlocksByTemplate,
  countTemplatesByArea,
  createBlockTemplate,
  createDayMode,
  createGoal,
  createGoalArea,
  createHabit,
  deleteBlockTemplate,
  deleteDayMode,
  deleteGoalArea,
  deleteGoalById,
  deleteModeBlock,
  ensureSeeded,
  getGoalLifetimeEfforts,
  getKaizenReview,
  getOrCreateDaySchedule,
  getWeeklyOverview,
  LastModeError,
  listAllModeBlocks,
  listBlockTemplates,
  listDayModes,
  listGoalAreas,
  listGoals,
  listHabits,
  listModeBlocks,
  moveBlockToDate,
  reorderGoals,
  reorderHabits,
  rescheduleBlockTime,
  saveKaizenReview,
  setGoalCompleted,
  switchDayMode,
  TemplateInUseError,
  toggleHabitLog,
  updateBlockStatus,
  updateBlockTemplate,
  updateDayMode,
  updateGoal,
  updateGoalArea,
  updateHabit,
  updateModeBlock,
  updateModeBlockTime,
} from '../src/db/repo.ts';
import { migrateDb, type DbAdapter } from '../src/db/sqlite.ts';
import { selectModeForDate } from '../src/domain/schedule.ts';
import { kaizenSources } from '../src/features/kaizen/data.ts';
import { todaySources } from '../src/features/today/data.ts';
import { PROJECT, SESSION } from '../src/supabase/auth.ts';

/** Adapter wrapping bun:sqlite in-memory DB to match Exact's SQLite contract. */
function createMemoryDb(): { adapter: DbAdapter; raw: BunSqlite } {
  const raw = new BunSqlite(':memory:');

  const adapter: DbAdapter = {
    async execute(sql: string, params: SQLValue[] = []): Promise<SQLExecution> {
      const stmt = raw.prepare(sql);
      const res = stmt.run(...(params as never[]));
      return {
        changes: res.changes,
        lastInsertRowid: BigInt(res.lastInsertRowid),
      };
    },
    async query(sql: string, params: SQLValue[] = []): Promise<SQLRows> {
      const stmt = raw.prepare(sql);
      const columns = stmt.columnNames;
      const rows = stmt.values(...(params as never[])) as SQLValue[][];
      return { columns, rows };
    },
    async transaction(commands: SQLCommand[]): Promise<SQLExecution[]> {
      const results: SQLExecution[] = [];
      const tx = raw.transaction(() => {
        for (const cmd of commands) {
          const stmt = raw.prepare(cmd.sql);
          const res = stmt.run(...((cmd.params ?? []) as never[]));
          results.push({
            changes: res.changes,
            lastInsertRowid: BigInt(res.lastInsertRowid),
          });
        }
      });
      tx();
      return results;
    },
  };

  return { adapter, raw };
}

describe('SQLite schema, seeding & repository operations', () => {
  test('migrates idempotently and seeds starter routine once', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await migrateDb(adapter);

      const firstSeed = await ensureSeeded(adapter, 1000);
      const secondSeed = await ensureSeeded(adapter, 2000);
      expect(firstSeed).toBe(true);
      expect(secondSeed).toBe(false);

      const versionRow = await adapter.query('PRAGMA user_version');
      expect(Number(versionRow.rows[0][0])).toBe(5);

      const modeCount = await adapter.query('SELECT COUNT(*) FROM day_modes');
      expect(Number(modeCount.rows[0][0])).toBe(2);

      const pristineRow = await adapter.query(
        `SELECT value FROM sync_meta WHERE key = 'guest_pristine'`,
      );
      expect(String(pristineRow.rows[0][0])).toBe('1');

      // Automatic day materialization must keep guest_pristine = '1'
      await getOrCreateDaySchedule(adapter, '2026-12-16', 1500);
      const stillPristine = await adapter.query(
        `SELECT value FROM sync_meta WHERE key = 'guest_pristine'`,
      );
      expect(String(stillPristine.rows[0][0])).toBe('1');

      // Explicit user mutation must flip guest_pristine = '0'
      await createGoal(
        adapter,
        {
          title: 'Dirty Guest Goal',
          area: 'study',
          targetUnit: 'minutes',
          weeklyTarget: 60,
        },
        1600,
      );
      const dirtyRow = await adapter.query(
        `SELECT value FROM sync_meta WHERE key = 'guest_pristine'`,
      );
      expect(String(dirtyRow.rows[0][0])).toBe('0');
    } finally {
      raw.close();
    }
  });

  test('ensureSeeded skips inserting unowned starter rows when owner_user_id is already set', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await adapter.execute(
        `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', 'user-1')`,
      );

      const seeded = await ensureSeeded(adapter, 1000);
      expect(seeded).toBe(false);

      const modeCount = await adapter.query('SELECT COUNT(*) FROM day_modes');
      expect(Number(modeCount.rows[0][0])).toBe(0);
    } finally {
      raw.close();
    }
  });

  test('lazily materializes a day, supports status updates, moving blocks across days, habits, shutdown & weekly overview', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      // Wednesday 2026-12-16 -> Workday mode (4 blocks)
      const wednesday = await getOrCreateDaySchedule(adapter, '2026-12-16', 2000);
      expect(wednesday.blocks).toHaveLength(4);
      expect(wednesday.habits).toHaveLength(3);
      expect(wednesday.instance.shutdown_minute).toBe(19 * 60);

      const modeId = wednesday.instance.mode_id!;
      const templateBefore = await listModeBlocks(adapter, modeId);

      // Mark first block done and second block moved to tomorrow (assigning goals explicitly in Today).
      const goalsList = await listGoals(adapter);
      const mvpGoalRow = goalsList.find((g) => g.title === 'Ship Core Product MVP')!;
      const readingGoalRow = goalsList.find((g) => g.title === 'Learn Systems Design')!;
      const deepWork = wednesday.blocks.find((b) => b.category === 'deep_work')!;
      const exercise = wednesday.blocks.find((b) => b.category === 'exercise')!;
      const study = wednesday.blocks.find((b) => b.category === 'study')!;

      expect(deepWork.goal_id).toBeNull();
      expect(exercise.goal_id).toBeNull();
      expect(study.goal_id).toBeNull();

      await updateBlockStatus(adapter, deepWork.id, 'done', null, null, '', 3000, mvpGoalRow.id);
      await updateBlockStatus(adapter, study.id, 'partial', 35, 'low_energy', 'Tired', 3100, readingGoalRow.id);
      const movedTarget = await moveBlockToDate(
        adapter,
        exercise.id,
        '2026-12-17',
        'unexpected_errand',
        'Bank errand',
        3200,
        undefined,
        14 * 60,
        15 * 60,
      );

      // Base DayMode template must remain completely unchanged
      const templateAfter = await listModeBlocks(adapter, modeId);
      expect(templateAfter).toHaveLength(templateBefore.length);

      // Tomorrow now has its Workday blocks PLUS the moved exercise block
      const thursday = await getOrCreateDaySchedule(adapter, '2026-12-17', 3300);
      expect(thursday.blocks.some((b) => b.id === movedTarget.id && b.status === 'planned')).toBe(
        true,
      );

      // Complete a habit and add an overtime block after shutdown
      await toggleHabitLog(adapter, wednesday.habits[0].id, '2026-12-16', true, 3400);
      await completeDayShutdown(adapter, '2026-12-16', 3500);
      const overtimeBlock = await addAdHocBlock(
        adapter,
        {
          dateKey: '2026-12-16',
          title: 'Urgent Client Delivery',
          category: 'deep_work',
          startMinute: 20 * 60,
          endMinute: 20 * 60 + 45,
          goalId: mvpGoalRow.id,
          isOvertime: true,
          frictionTag: 'urgent_deadline',
          frictionNote: 'Next-day launch',
        },
        3600,
      );
      await updateBlockStatus(
        adapter,
        overtimeBlock.id,
        'done',
        45,
        'urgent_deadline',
        'Next-day launch',
        3700,
      );

      // Weekly overview for week starting Monday 2026-12-14
      const overview = await getWeeklyOverview(adapter, '2026-12-14');
      const mvpGoal = overview.goals.find((g) => g.title === 'Ship Core Product MVP')!;
      const readingGoal = overview.goals.find((g) => g.title === 'Learn Systems Design')!;

      expect(mvpGoal.earned).toBe(120 + 45);
      expect(readingGoal.earned).toBe(35);
      expect(overview.overtime_blocks).toBe(1);
      expect(overview.overtime_minutes).toBe(45);
      expect(overview.moved_blocks).toBe(1);
      expect(overview.partial_blocks).toBe(1);
      expect(overview.habits[0].completed_days).toBe(1);

      // Every write marks sync_state = 'pending'
      const pendingRows = await adapter.query(
        `SELECT COUNT(*) FROM day_blocks WHERE sync_state = 'pending'`,
      );
      expect(Number(pendingRows.rows[0][0])).toBeGreaterThan(0);

      // Switching Wednesday to Weekend mode keeps the done/partial/moved/overtime blocks
      const weekendModeRow = await adapter.query(
        `SELECT id FROM day_modes WHERE name = 'Weekend' LIMIT 1`,
      );
      await switchDayMode(adapter, '2026-12-16', String(weekendModeRow.rows[0][0]), 4000);
      const wednesdayAfterSwitch = await getOrCreateDaySchedule(adapter, '2026-12-16', 4100);
      expect(wednesdayAfterSwitch.blocks.some((b) => b.id === deepWork.id && b.status === 'done')).toBe(
        true,
      );
      expect(wednesdayAfterSwitch.blocks.some((b) => b.id === overtimeBlock.id)).toBe(true);

      // Reschedule a planned block within the same day without modifying mode templates
      const plannedWeekend = wednesdayAfterSwitch.blocks.find((b) => b.status === 'planned')!;
      await rescheduleBlockTime(
        adapter,
        plannedWeekend.id,
        15 * 60,
        16 * 60,
        'unexpected_errand',
        'Shifted to afternoon',
        4200,
      );
      const reschedRow = await adapter.query(
        `SELECT start_minute, end_minute, friction_tag, sync_state FROM day_blocks WHERE id = ?`,
        [plannedWeekend.id],
      );
      expect(Number(reschedRow.rows[0][0])).toBe(15 * 60);
      expect(Number(reschedRow.rows[0][1])).toBe(16 * 60);
      expect(String(reschedRow.rows[0][2])).toBe('unexpected_errand');
      expect(String(reschedRow.rows[0][3])).toBe('pending');
    } finally {
      raw.close();
    }
  });

  test('manages goals, milestones, day modes, habits, and kaizen reviews with pending sync state', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      // Goals & milestones CRUD
      const goal = await createGoal(
        adapter,
        {
          title: 'Spanish Fluency',
          area: 'study',
          targetUnit: 'minutes',
          weeklyTarget: 180,
          targetDate: '2027-01-31',
        },
        2000,
      );
      await updateGoal(
        adapter,
        goal.id,
        {
          title: 'Spanish B2',
          area: 'study',
          targetUnit: 'minutes',
          weeklyTarget: 210,
          targetDate: '2027-02-28',
          archived: false,
        },
        2100,
      );
      await setGoalCompleted(adapter, goal.id, true, 2400);

      const goals = await listGoals(adapter);
      const updatedGoal = goals.find((g) => g.id === goal.id)!;
      expect(updatedGoal.title).toBe('Spanish B2');
      expect(updatedGoal.weekly_target).toBe(210);
      expect(updatedGoal.target_date).toBe('2027-02-28');
      expect(updatedGoal.completed_at).toBe(2400);
      await setGoalCompleted(adapter, goal.id, false, 2500);
      expect((await listGoals(adapter)).find((g) => g.id === goal.id)!.completed_at).toBeNull();

      // Day modes, template blocks & habits CRUD
      const lightMode = await createDayMode(
        adapter,
        { name: 'Light Day', shutdownMinute: 17 * 60 + 30, weekdays: [5] },
        2600,
      );
      await updateDayMode(
        adapter,
        lightMode.id,
        { name: 'Light Friday', shutdownMinute: 17 * 60, weekdays: [5] },
        2700,
      );
      const tmpl = await addModeBlock(
        adapter,
        {
          modeId: lightMode.id,
          title: 'Light Review',
          category: 'study',
          startMinute: 9 * 60,
          endMinute: 10 * 60,
          goalId: goal.id,
        },
        2800,
      );
      expect((await listAllModeBlocks(adapter)).some((b) => b.id === tmpl.id)).toBe(true);
      await deleteModeBlock(adapter, tmpl.id, 2900);
      expect((await listModeBlocks(adapter, lightMode.id))).toHaveLength(0);

      const habit = await createHabit(adapter, 'Read 10 pages', 5, 3000);
      await archiveHabit(adapter, habit.id, 3100);
      const archivedHabit = (await listHabits(adapter)).find((h) => h.id === habit.id)!;
      expect(archivedHabit.archived).toBe(true);

      // Kaizen weekly review upsert
      expect(await getKaizenReview(adapter, '2026-12-14')).toBeNull();
      await saveKaizenReview(
        adapter,
        '2026-12-14',
        'Morning deep work rhythm worked well',
        'Trim afternoon block to 45m',
        3200,
      );
      await saveKaizenReview(
        adapter,
        '2026-12-14',
        'Morning deep work + hydration worked well',
        'Trim afternoon block to 45m',
        3300,
      );
      const review = (await getKaizenReview(adapter, '2026-12-14'))!;
      expect(review.keep_note).toBe('Morning deep work + hydration worked well');
      expect(review.sync_state).toBe('pending');
    } finally {
      raw.close();
    }
  });

  test('JD-S2: revives soft-deleted day_instances and kaizen_reviews without UNIQUE constraint crash', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      await adapter.execute(
        `INSERT INTO day_instances (id, user_id, date_key, mode_id, shutdown_minute, shutdown_completed_at, reflection_note, updated_at, deleted_at, sync_state)
         VALUES ('tombstone-day-1', 'user-1', '2026-12-21', NULL, 1140, NULL, '', 500, 500, 'synced')`,
      );
      await adapter.execute(
        `INSERT INTO kaizen_reviews (id, user_id, week_start_key, keep_note, adjust_note, completed_at, updated_at, deleted_at, sync_state)
         VALUES ('tombstone-review-1', 'user-1', '2026-12-21', 'old', 'old', 500, 500, 500, 'synced')`,
      );

      const day = await getOrCreateDaySchedule(adapter, '2026-12-21', 2000);
      expect(day.instance.id).toBe('tombstone-day-1');
      expect(day.instance.deleted_at).toBeNull();
      expect(day.instance.sync_state).toBe('pending');

      const revivedReview = await saveKaizenReview(
        adapter,
        '2026-12-21',
        'Keep steady cadence',
        'Protect mornings',
        2100,
      );
      expect(revivedReview.id).toBe('tombstone-review-1');
      expect(revivedReview.deleted_at).toBeNull();
      expect(revivedReview.sync_state).toBe('pending');
      expect(revivedReview.keep_note).toBe('Keep steady cadence');
    } finally {
      raw.close();
    }
  });

  test('JD-S3: prevents duplicate moved blocks, rejects same-day or third-day re-move, and clears stale moved_to_date', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      const wednesday = await getOrCreateDaySchedule(adapter, '2026-12-16', 2000);
      const exercise = wednesday.blocks.find((b) => b.category === 'exercise')!;

      // Rejects impossible calendar date and same-day move.
      await expect(
        moveBlockToDate(adapter, exercise.id, '2026-02-30', null, '', 2100),
      ).rejects.toThrow('Non-existent calendar date');
      await expect(
        moveBlockToDate(adapter, exercise.id, '2026-12-16', null, '', 2100),
      ).rejects.toThrow('Target date must be different');

      // First move creates one ad-hoc target copy on 2026-12-17 in a free slot (in addition to Thursday's template block).
      const movedTarget = await moveBlockToDate(
        adapter,
        exercise.id,
        '2026-12-17',
        'unexpected_errand',
        'First',
        2200,
        undefined,
        14 * 60,
        15 * 60,
      );
      const countAfterFirstMove = Number(
        (await adapter.query(`SELECT COUNT(*) FROM day_blocks WHERE date_key = '2026-12-17' AND title = ? AND source_mode_block_id IS NULL`, [exercise.title])).rows[0][0],
      );
      expect(countAfterFirstMove).toBe(1);
      expect(movedTarget.source_mode_block_id).toBeNull();

      // Re-saving same moved block with same moved_to_date updates friction metadata without duplicating.
      const resaved = await moveBlockToDate(
        adapter,
        exercise.id,
        '2026-12-17',
        'low_energy',
        'Updated note',
        2300,
      );
      expect(resaved.id).toBe(exercise.id);
      expect(resaved.friction_tag).toBe('low_energy');
      expect(resaved.friction_note).toBe('Updated note');
      const countAfterResave = Number(
        (await adapter.query(`SELECT COUNT(*) FROM day_blocks WHERE date_key = '2026-12-17' AND title = ? AND source_mode_block_id IS NULL`, [exercise.title])).rows[0][0],
      );
      expect(countAfterResave).toBe(1);

      // Rejects re-moving an already-moved source block to a third date.
      await expect(
        moveBlockToDate(adapter, exercise.id, '2026-12-18', null, '', 2400),
      ).rejects.toThrow('already been moved');

      // Resetting status away from 'moved' clears stale moved_to_date.
      await updateBlockStatus(adapter, exercise.id, 'done', null, null, '', 2500);
      const resetRow = await adapter.query(
        `SELECT status, moved_to_date FROM day_blocks WHERE id = ?`,
        [exercise.id],
      );
      expect(String(resetRow.rows[0][0])).toBe('done');
      expect(resetRow.rows[0][1]).toBeNull();
    } finally {
      raw.close();
    }
  });

  test('archives a goal cleanly without mutating unrelated fields', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const goal = await createGoal(
        adapter,
        { title: 'Keep Title', area: 'work', targetUnit: 'minutes', weeklyTarget: 120 },
        1500,
      );
      await archiveGoalById(adapter, goal.id, 1600);
      const updated = (await listGoals(adapter)).find((g) => g.id === goal.id)!;
      expect(updated.archived).toBe(true);
      expect(updated.title).toBe('Keep Title');
      expect(updated.weekly_target).toBe(120);
      expect(updated.sync_state).toBe('pending');
    } finally {
      raw.close();
    }
  });

  test('createDayMode and updateDayMode clear conflicting weekdays from existing modes', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      // Wednesday (weekday 3) starts assigned to Workday.
      const custom = await createDayMode(
        adapter,
        { name: 'Deep Wed', shutdownMinute: 18 * 60, weekdays: [3] },
        2000,
      );
      const modesAfterCreate = await listDayModes(adapter);
      const workdayAfterCreate = modesAfterCreate.find((m) => m.name === 'Workday')!;
      expect(workdayAfterCreate.weekdays).not.toContain(3);
      expect(selectModeForDate(modesAfterCreate, '2026-12-16')?.id).toBe(custom.id);

      // Reassign Friday (weekday 5) to custom mode via updateDayMode.
      await updateDayMode(
        adapter,
        custom.id,
        { name: 'Deep Wed/Fri', shutdownMinute: 18 * 60, weekdays: [3, 5] },
        2100,
      );
      const modesAfterUpdate = await listDayModes(adapter);
      const workdayAfterUpdate = modesAfterUpdate.find((m) => m.name === 'Workday')!;
      expect(workdayAfterUpdate.weekdays).not.toContain(3);
      expect(workdayAfterUpdate.weekdays).not.toContain(5);
      expect(selectModeForDate(modesAfterUpdate, '2026-12-18')?.id).toBe(custom.id);
    } finally {
      raw.close();
    }
  });

  test('rescheduleBlockTime recalculates actual_minutes for done blocks and preserves it for partial blocks', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 2000);
      const doneBlock = wed.blocks[0];
      const partialBlock = wed.blocks[1];

      await updateBlockStatus(adapter, doneBlock.id, 'done', null, null, '', 2100);
      await rescheduleBlockTime(adapter, doneBlock.id, 9 * 60, 10 * 60 + 30, null, '', 2200);
      const doneRow = await adapter.query(`SELECT actual_minutes FROM day_blocks WHERE id = ?`, [doneBlock.id]);
      expect(Number(doneRow.rows[0][0])).toBe(90);

      await updateBlockStatus(adapter, partialBlock.id, 'partial', 25, null, '', 2300);
      await rescheduleBlockTime(adapter, partialBlock.id, 13 * 60, 15 * 60, null, '', 2400);
      const partialRow = await adapter.query(`SELECT actual_minutes FROM day_blocks WHERE id = ?`, [partialBlock.id]);
      expect(Number(partialRow.rows[0][0])).toBe(25);
    } finally {
      raw.close();
    }
  });

  test('migrates v1 SQLite database incrementally to v2 with goal_areas backfill and milestone due_date', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      // Simulate an existing v1 database before v2 columns/table existed.
      await adapter.transaction([
        {
          sql: `CREATE TABLE day_modes (
            id TEXT PRIMARY KEY, user_id TEXT NULL, name TEXT NOT NULL,
            shutdown_minute INTEGER NOT NULL, weekdays_json TEXT NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE goals (
            id TEXT PRIMARY KEY, user_id TEXT NULL, title TEXT NOT NULL, area TEXT NOT NULL,
            target_unit TEXT NOT NULL, weekly_target INTEGER NOT NULL,
            has_milestones INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE mode_blocks (
            id TEXT PRIMARY KEY, user_id TEXT NULL, mode_id TEXT NOT NULL, title TEXT NOT NULL,
            category TEXT NOT NULL, start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL,
            goal_id TEXT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE goal_milestones (
            id TEXT PRIMARY KEY, user_id TEXT NULL, goal_id TEXT NOT NULL, title TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0, completed_at INTEGER NULL,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE day_instances (
            id TEXT PRIMARY KEY, user_id TEXT NULL, date_key TEXT NOT NULL UNIQUE, mode_id TEXT NULL,
            shutdown_minute INTEGER NOT NULL, shutdown_completed_at INTEGER NULL,
            reflection_note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
            deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE day_blocks (
            id TEXT PRIMARY KEY, user_id TEXT NULL, date_key TEXT NOT NULL, source_mode_block_id TEXT NULL,
            goal_id TEXT NULL, title TEXT NOT NULL, category TEXT NOT NULL,
            start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'planned', actual_minutes INTEGER NOT NULL DEFAULT 0,
            moved_to_date TEXT NULL, is_overtime INTEGER NOT NULL DEFAULT 0,
            friction_tag TEXT NULL, friction_note TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE habits (
            id TEXT PRIMARY KEY, user_id TEXT NULL, title TEXT NOT NULL,
            weekly_target_days INTEGER NOT NULL DEFAULT 5, sort_order INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
            deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE habit_logs (
            id TEXT PRIMARY KEY, user_id TEXT NULL, habit_id TEXT NOT NULL, date_key TEXT NOT NULL,
            completed INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
            deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending',
            UNIQUE(habit_id, date_key)
          )`,
        },
        {
          sql: `CREATE TABLE kaizen_reviews (
            id TEXT PRIMARY KEY, user_id TEXT NULL, week_start_key TEXT NOT NULL UNIQUE,
            keep_note TEXT NOT NULL DEFAULT '', adjust_note TEXT NOT NULL DEFAULT '',
            completed_at INTEGER NULL, updated_at INTEGER NOT NULL,
            deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        { sql: `CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)` },
        {
          sql: `INSERT INTO goals (id, user_id, title, area, target_unit, weekly_target, has_milestones, archived, updated_at, deleted_at, sync_state)
                VALUES ('g-work', 'u-1', 'Ship App', 'work', 'minutes', 300, 1, 0, 1000, NULL, 'synced'),
                       ('g-custom', 'u-1', 'Paint', 'Art', 'sessions', 2, 0, 0, 1000, NULL, 'synced')`,
        },
        {
          sql: `INSERT INTO goal_milestones (id, user_id, goal_id, title, sort_order, completed_at, updated_at, deleted_at, sync_state)
                VALUES ('ms-1', 'u-1', 'g-work', 'Step 1', 0, NULL, 1000, NULL, 'synced')`,
        },
        { sql: `PRAGMA user_version = 1` },
      ]);

      await migrateDb(adapter);
      // Must be idempotent on repeated calls.
      await migrateDb(adapter);

      const versionRow = await adapter.query('PRAGMA user_version');
      expect(Number(versionRow.rows[0][0])).toBe(5);

      const areasRes = await adapter.query(
        `SELECT id, user_id, name, sort_order FROM goal_areas WHERE deleted_at IS NULL ORDER BY sort_order ASC`,
      );
      const areaNames = areasRes.rows.map((r) => String(r[2]));
      expect(areaNames).toContain('Work');
      expect(areaNames).toContain('Study');
      expect(areaNames).toContain('Exercise');
      expect(areaNames).toContain('Personal');
      expect(areaNames).toContain('Art');

      const goalsRes = await adapter.query(
        `SELECT g.id, g.area_id, a.name FROM goals g JOIN goal_areas a ON a.id = g.area_id ORDER BY g.id ASC`,
      );
      expect(goalsRes.rows.length).toBe(2);
      expect(String(goalsRes.rows[0][0])).toBe('g-custom');
      expect(String(goalsRes.rows[0][2])).toBe('Art');
      expect(String(goalsRes.rows[1][0])).toBe('g-work');
      expect(String(goalsRes.rows[1][2])).toBe('Work');

      const tablesAfter = await adapter.query(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'goal_milestones'`,
      );
      expect(tablesAfter.rows).toHaveLength(0);
      const goalCols = await adapter.query('PRAGMA table_info(goals)');
      expect(goalCols.rows.some((r) => String(r[1]) === 'target_date')).toBe(true);
      expect(goalCols.rows.some((r) => String(r[1]) === 'completed_at')).toBe(true);
      for (const tbl of ['block_templates', 'mode_blocks', 'day_blocks']) {
        const cols = await adapter.query(`PRAGMA table_info(${tbl})`);
        expect(cols.rows.some((r) => String(r[1]) === 'color')).toBe(true);
      }
    } finally {
      raw.close();
    }
  });

  test('manages Goal Areas CRUD and blocks deletion when referenced by active or archived goals', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      // Create custom area, reject empty & case-insensitive duplicate.
      const finance = await createGoalArea(adapter, '  Finance  ', 1100, undefined, 'u-1');
      expect(finance.name).toBe('Finance');
      expect(finance.sync_state).toBe('pending');
      await expect(createGoalArea(adapter, '   ', 1200)).rejects.toThrow();
      await expect(createGoalArea(adapter, 'finance', 1200)).rejects.toThrow();

      // Rename updates both goal_areas and referencing goals.area.
      const activeGoal = await createGoal(
        adapter,
        { title: 'Build emergency fund', areaId: finance.id, area: '', targetUnit: 'sessions', weeklyTarget: 1 },
        1300,
      );
      await updateGoalArea(adapter, finance.id, 'Personal Finance', 1400);
      const areasAfterRename = await listGoalAreas(adapter);
      expect(areasAfterRename.find((a) => a.id === finance.id)?.name).toBe('Personal Finance');
      const goalsAfterRename = await listGoals(adapter);
      expect(goalsAfterRename.find((g) => g.id === activeGoal.id)?.area).toBe('Personal Finance');

      // Block deleting an area referenced by an active goal.
      await expect(deleteGoalArea(adapter, finance.id, 1500)).rejects.toBeInstanceOf(AreaInUseError);

      // Archive the goal — deleting the area MUST STILL be blocked because deleted_at IS NULL.
      await archiveGoalById(adapter, activeGoal.id, 1600);
      const counts = await countGoalsByArea(adapter);
      expect(counts.get(finance.id)).toBe(1);
      await expect(deleteGoalArea(adapter, finance.id, 1700)).rejects.toBeInstanceOf(AreaInUseError);

      // Unused area deletes cleanly (soft-delete).
      const unused = await createGoalArea(adapter, 'Hobbies', 1800, undefined, 'u-1');
      await deleteGoalArea(adapter, unused.id, 1900);
      const finalAreas = await listGoalAreas(adapter);
      expect(finalAreas.some((a) => a.id === unused.id)).toBe(false);
    } finally {
      raw.close();
    }
  });

  test('supports optional target_date on SMART goals, rejects invalid dates, and computes lifetime efforts', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      await expect(
        createGoal(adapter, { title: 'Bad date', area: 'work', targetUnit: 'minutes', weeklyTarget: 60, targetDate: '2026-02-30' }, 1100),
      ).rejects.toThrow();

      const g = await createGoal(
        adapter,
        { title: 'Workout App', area: 'work', targetUnit: 'minutes', weeklyTarget: 300, targetDate: '2027-01-15' },
        1200,
      );
      expect(g.target_date).toBe('2027-01-15');

      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 1300);
      await updateBlockStatus(adapter, wed.blocks[0].id, 'done', 90, null, '', 1400, g.id);
      await updateBlockStatus(adapter, wed.blocks[1].id, 'partial', 35, null, '', 1500, g.id);
      const efforts = await getGoalLifetimeEfforts(adapter);
      expect(efforts.get(g.id)).toEqual({ total_minutes: 125, total_sessions: 1 });

      // Clear target_date back to null.
      await updateGoal(
        adapter,
        g.id,
        { title: 'Workout App', area: 'work', targetUnit: 'minutes', weeklyTarget: 300, targetDate: null, archived: false },
        1600,
      );
      expect((await listGoals(adapter)).find((x) => x.id === g.id)?.target_date).toBeNull();
    } finally {
      raw.close();
    }
  });

  test('rejects overlapping blocks in Day Modes and Today while allowing adjacent and skipped/moved slots', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const modes = await listDayModes(adapter);
      const workday = modes.find((m) => m.name === 'Workday')!;

      // Workday has 08:30–10:30 Deep Work.
      await expect(
        addModeBlock(
          adapter,
          { modeId: workday.id, title: 'Overlap', category: 'study', startMinute: 10 * 60, endMinute: 11 * 60, goalId: null },
          1100,
        ),
      ).rejects.toBeInstanceOf(BlockOverlapError);

      // Adjacent 10:30–11:30 succeeds.
      const adj = await addModeBlock(
        adapter,
        { modeId: workday.id, title: 'Adjacent', category: 'study', startMinute: 10 * 60 + 30, endMinute: 11 * 60 + 30, goalId: null },
        1200,
      );
      expect(adj.start_minute).toBe(10 * 60 + 30);

      // Today ad-hoc overlap rejected; adjacent succeeds.
      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 1300);
      await expect(
        addAdHocBlock(
          adapter,
          { dateKey: '2026-12-16', title: 'Bad AdHoc', category: 'custom', startMinute: 9 * 60, endMinute: 9 * 60 + 30, goalId: null, isOvertime: false, frictionTag: null, frictionNote: '' },
          1400,
        ),
      ).rejects.toBeInstanceOf(BlockOverlapError);

      // Reschedule colliding with Exercise (12:30–13:30) rejected.
      const deepWork = wed.blocks.find((b) => b.title === 'Deep Work')!;
      const strength = wed.blocks.find((b) => b.title === 'Exercise')!;
      await expect(
        rescheduleBlockTime(adapter, deepWork.id, 12 * 60, 13 * 60, null, '', 1500),
      ).rejects.toBeInstanceOf(BlockOverlapError);

      // Self-shift succeeds.
      await rescheduleBlockTime(adapter, deepWork.id, 8 * 60, 10 * 60, null, '', 1600);

      // Skipping Exercise frees its slot for rescheduling.
      await updateBlockStatus(adapter, strength.id, 'skipped', null, null, '', 1700);
      await rescheduleBlockTime(adapter, deepWork.id, 12 * 60 + 30, 13 * 60 + 30, null, '', 1800);

      // Move to tomorrow at occupied slot rejected; move to free slot succeeds.
      await expect(
        moveBlockToDate(adapter, deepWork.id, '2026-12-17', null, '', 1900),
      ).rejects.toBeInstanceOf(BlockOverlapError);

      const moved = await moveBlockToDate(
        adapter,
        deepWork.id,
        '2026-12-17',
        null,
        '',
        2000,
        undefined,
        14 * 60,
        15 * 60,
      );
      expect(moved.start_minute).toBe(14 * 60);
      expect(moved.end_minute).toBe(15 * 60);
    } finally {
      raw.close();
    }
  });

  test('updates existing habit title and clamped weekly target days', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const habits = await listHabits(adapter);
      const first = habits[0];

      await updateHabit(adapter, first.id, 'Drink 3L water', 9, 2000);
      const updated = (await listHabits(adapter)).find((h) => h.id === first.id)!;
      expect(updated.title).toBe('Drink 3L water');
      expect(updated.weekly_target_days).toBe(7);
      expect(updated.sync_state).toBe('pending');

      await updateHabit(adapter, first.id, 'Drink water', 0, 2100);
      const clampedLow = (await listHabits(adapter)).find((h) => h.id === first.id)!;
      expect(clampedLow.weekly_target_days).toBe(1);
    } finally {
      raw.close();
    }
  });

  test('clamps weekly_target to 1..7 for sessions goals while keeping minutes uncapped', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      const highSess = await createGoal(
        adapter,
        { title: 'Run', area: 'exercise', targetUnit: 'sessions', weeklyTarget: 12 },
        1100,
      );
      expect(highSess.weekly_target).toBe(7);

      const lowSess = await createGoal(
        adapter,
        { title: 'Stretch', area: 'exercise', targetUnit: 'sessions', weeklyTarget: 0 },
        1200,
      );
      expect(lowSess.weekly_target).toBe(1);

      await updateGoal(
        adapter,
        highSess.id,
        { title: 'Run', area: 'exercise', targetUnit: 'sessions', weeklyTarget: 9, archived: false },
        1300,
      );
      const updatedSess = (await listGoals(adapter)).find((g) => g.id === highSess.id)!;
      expect(updatedSess.weekly_target).toBe(7);

      const minsGoal = await createGoal(
        adapter,
        { title: 'Deep Work', area: 'work', targetUnit: 'minutes', weeklyTarget: 300 },
        1400,
      );
      expect(minsGoal.weekly_target).toBe(300);
    } finally {
      raw.close();
    }
  });

  test('updateModeBlock updates fields, excludes self from overlap check, and rejects conflicts', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const modes = await listDayModes(adapter);
      const workday = modes.find((m) => m.name === 'Workday')!;
      const goals = await listGoals(adapter);
      const blocks = await listModeBlocks(adapter, workday.id);
      const first = blocks.find((b) => b.title === 'Deep Work')!; // 08:30–10:30
      const second = blocks.find((b) => b.title === 'Exercise')!; // 12:30–13:30

      // Rejects overlap with another block in same mode.
      await expect(
        updateModeBlock(
          adapter,
          first.id,
          {
            title: 'Overlap Attempt',
            category: 'deep_work',
            startMinute: second.start_minute,
            endMinute: second.end_minute,
            goalId: null,
          },
          1100,
        ),
      ).rejects.toBeInstanceOf(BlockOverlapError);

      // Allows shifting its own interval slightly (overlapping its old slot) & changing goal/title/category.
      await updateModeBlock(
        adapter,
        first.id,
        {
          title: 'Focused Deep Work',
          category: 'study',
          startMinute: 9 * 60,
          endMinute: 11 * 60,
          goalId: goals[1].id,
        },
        1200,
      );

      const updated = (await listModeBlocks(adapter, workday.id)).find((b) => b.id === first.id)!;
      expect(updated.title).toBe('Focused Deep Work');
      expect(updated.category).toBe('study');
      expect(updated.start_minute).toBe(9 * 60);
      expect(updated.end_minute).toBe(11 * 60);
      expect(updated.goal_id).toBe(goals[1].id);
      expect(updated.sync_state).toBe('pending');
    } finally {
      raw.close();
    }
  });

  test('migrates v2 SQLite database incrementally to v3 with block_templates backfill', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await adapter.transaction([
        {
          sql: `CREATE TABLE goal_areas (
            id TEXT PRIMARY KEY, user_id TEXT NULL, name TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
            deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE day_modes (
            id TEXT PRIMARY KEY, user_id TEXT NULL, name TEXT NOT NULL,
            shutdown_minute INTEGER NOT NULL, weekdays_json TEXT NOT NULL,
            is_default INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE goals (
            id TEXT PRIMARY KEY, user_id TEXT NULL, title TEXT NOT NULL, area_id TEXT NOT NULL,
            area TEXT NOT NULL, target_unit TEXT NOT NULL, weekly_target INTEGER NOT NULL,
            has_milestones INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE mode_blocks (
            id TEXT PRIMARY KEY, user_id TEXT NULL, mode_id TEXT NOT NULL, title TEXT NOT NULL,
            category TEXT NOT NULL, start_minute INTEGER NOT NULL, end_minute INTEGER NOT NULL,
            goal_id TEXT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE day_blocks (
            id TEXT PRIMARY KEY, user_id TEXT NULL, date_key TEXT NOT NULL, source_mode_block_id TEXT NULL,
            goal_id TEXT NULL, title TEXT NOT NULL, category TEXT NOT NULL, start_minute INTEGER NOT NULL,
            end_minute INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'planned', actual_minutes INTEGER NOT NULL DEFAULT 0,
            moved_to_date TEXT NULL, is_overtime INTEGER NOT NULL DEFAULT 0, friction_tag TEXT NULL,
            friction_note TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, deleted_at INTEGER NULL,
            sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
        },
        {
          sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('a-work', 'u-1', 'Work', 0, 1000, NULL, 'synced'),
                       ('a-personal', 'u-1', 'Personal', 1, 1000, NULL, 'synced')`,
        },
        {
          sql: `INSERT INTO goals (id, user_id, title, area_id, area, target_unit, weekly_target, has_milestones, archived, updated_at, deleted_at, sync_state)
                VALUES ('g-1', 'u-1', 'Ship', 'a-work', 'Work', 'minutes', 300, 0, 0, 1000, NULL, 'synced')`,
        },
        {
          sql: `INSERT INTO mode_blocks (id, user_id, mode_id, title, category, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('mb-1', 'u-1', 'm-1', 'Deep Work', 'deep_work', 540, 600, 'g-1', 0, 1000, NULL, 'synced'),
                       ('mb-2', 'u-1', 'm-1', 'Evening Rest', 'rest', 1140, 1200, NULL, 1, 1000, NULL, 'synced'),
                       ('mb-deleted', 'u-1', 'm-1', 'Ghost', 'custom', 60, 120, NULL, 2, 1000, 1001, 'synced')`,
        },
        { sql: `PRAGMA user_version = 2` },
      ]);

      await migrateDb(adapter);
      await migrateDb(adapter);

      const ver = await adapter.query('PRAGMA user_version');
      expect(Number(ver.rows[0][0])).toBe(5);

      const templates = await listBlockTemplates(adapter);
      expect(templates).toHaveLength(2);
      const deepWorkTpl = templates.find((t) => t.title === 'Deep Work')!;
      const restTpl = templates.find((t) => t.title === 'Evening Rest')!;
      expect(deepWorkTpl.area_id).toBe('a-work');
      expect(deepWorkTpl.is_rest).toBe(false);
      expect(deepWorkTpl.goal_id).toBe('g-1');
      expect(restTpl.area_id).toBe('a-personal');
      expect(restTpl.is_rest).toBe(true);

      const mbRows = await listAllModeBlocks(adapter);
      expect(mbRows.find((b) => b.id === 'mb-1')?.template_id).toBe(deepWorkTpl.id);
      expect(mbRows.find((b) => b.id === 'mb-2')?.template_id).toBe(restTpl.id);
    } finally {
      raw.close();
    }
  });

  test('manages block_templates CRUD, propagates edits to mode_blocks without altering day_blocks, and protects area/template deletion', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      const areas = await listGoalAreas(adapter);
      const workArea = areas.find((a) => a.name === 'Work')!;
      const customArea = await createGoalArea(adapter, 'Creative', 1100, undefined, 'u-1');
      const modes = await listDayModes(adapter);
      const weekend = modes.find((m) => m.name === 'Weekend')!;
      const goals = await listGoals(adapter);

      // Create time block template referencing Creative (0 goals, 1 template) with muted sage color.
      const tpl = await createBlockTemplate(
        adapter,
        { title: 'Sketch Session', areaId: customArea.id, isRest: false, goalId: goals[0].id, color: 'sage' },
        1200,
        undefined,
        'u-1',
      );
      expect(tpl.sync_state).toBe('pending');
      expect(tpl.color).toBe('sage');
      expect((await countTemplatesByArea(adapter)).get(customArea.id)).toBe(1);

      // Deleting Creative area must be blocked by Template reference even though it has 0 goals.
      await expect(deleteGoalArea(adapter, customArea.id, 1250)).rejects.toBeInstanceOf(
        AreaInUseError,
      );

      // Add mode block referencing tpl (copies color, leaves goal_id null).
      const mb = await addModeBlock(
        adapter,
        {
          modeId: weekend.id,
          templateId: tpl.id,
          title: 'ignored',
          category: 'custom',
          startMinute: 14 * 60,
          endMinute: 15 * 60,
          goalId: null,
        },
        1300,
        undefined,
        'u-1',
      );
      expect(mb.title).toBe('Sketch Session');
      expect(mb.color).toBe('sage');
      expect(mb.goal_id).toBeNull();
      expect(mb.template_id).toBe(tpl.id);
      expect((await countModeBlocksByTemplate(adapter)).get(tpl.id)).toBe(1);

      // Materialize Saturday 2026-12-19 to ensure day_blocks snapshot color and stay untouched on template edit.
      const saturday = await getOrCreateDaySchedule(adapter, '2026-12-19', 1400);
      const satBlock = saturday.blocks.find((b) => b.source_mode_block_id === mb.id)!;
      expect(satBlock.title).toBe('Sketch Session');
      expect(satBlock.color).toBe('sage');

      // Deleting template while referenced by mode block fails with TemplateInUseError.
      await expect(deleteBlockTemplate(adapter, tpl.id, 1450)).rejects.toBeInstanceOf(
        TemplateInUseError,
      );

      // Updating template propagates color/title to mode_blocks but leaves materialized day_blocks unchanged.
      await updateBlockTemplate(
        adapter,
        tpl.id,
        { title: 'Deep Design Rest', areaId: workArea.id, isRest: true, goalId: null, color: 'sand' },
        1500,
      );
      const updatedMb = (await listModeBlocks(adapter, weekend.id)).find((b) => b.id === mb.id)!;
      expect(updatedMb.title).toBe('Deep Design Rest');
      expect(updatedMb.category).toBe('rest');
      expect(updatedMb.color).toBe('sand');
      expect(updatedMb.goal_id).toBeNull();
      expect(updatedMb.sync_state).toBe('pending');

      const satAfter = await getOrCreateDaySchedule(adapter, '2026-12-19', 1550);
      expect(satAfter.blocks.find((b) => b.id === satBlock.id)?.title).toBe('Sketch Session');
      expect(satAfter.blocks.find((b) => b.id === satBlock.id)?.color).toBe('sage');

      // updateModeBlockTime only updates start/end and rejects overlap.
      await updateModeBlockTime(adapter, mb.id, 15 * 60, 16 * 60, 1600);
      const shifted = (await listModeBlocks(adapter, weekend.id)).find((b) => b.id === mb.id)!;
      expect(shifted.start_minute).toBe(15 * 60);
      expect(shifted.end_minute).toBe(16 * 60);
      expect(shifted.title).toBe('Deep Design Rest');
      await expect(
        updateModeBlockTime(adapter, mb.id, 18 * 60, 19 * 60, 1650),
      ).rejects.toBeInstanceOf(BlockOverlapError);

      // Removing mode block frees both template and unused area for soft deletion.
      await deleteModeBlock(adapter, mb.id, 1700);
      await deleteBlockTemplate(adapter, tpl.id, 1750);
      await deleteGoalArea(adapter, customArea.id, 1800);
      expect((await listBlockTemplates(adapter)).some((t) => t.id === tpl.id)).toBe(false);
    } finally {
      raw.close();
    }
  });

  test('updateBlockStatus assigns, switches, and clears goal_id while preserving omitted goal_id', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const goals = await listGoals(adapter);
      const mvp = goals.find((g) => g.title === 'Ship Core Product MVP')!;
      const reading = goals.find((g) => g.title === 'Learn Systems Design')!;
      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 1100);
      const learning = wed.blocks.find((b) => b.title === 'Learning')!;

      expect(learning.goal_id).toBeNull();

      // Assign reading goal.
      await updateBlockStatus(adapter, learning.id, 'done', null, null, '', 1200, reading.id);
      let overview = await getWeeklyOverview(adapter, '2026-12-14');
      expect(overview.goals.find((g) => g.goal_id === reading.id)?.earned).toBe(60);

      // Omitting goalId preserves the assigned goal.
      await updateBlockStatus(adapter, learning.id, 'partial', 30, null, '', 1300);
      overview = await getWeeklyOverview(adapter, '2026-12-14');
      expect(overview.goals.find((g) => g.goal_id === reading.id)?.earned).toBe(30);

      // Switch to MVP goal.
      await updateBlockStatus(adapter, learning.id, 'done', null, null, '', 1400, mvp.id);
      overview = await getWeeklyOverview(adapter, '2026-12-14');
      expect(overview.goals.find((g) => g.goal_id === reading.id)?.earned).toBe(0);
      expect(overview.goals.find((g) => g.goal_id === mvp.id)?.earned).toBe(60);

      // Clear goal back to null (free activity).
      await updateBlockStatus(adapter, learning.id, 'done', null, null, '', 1500, null);
      overview = await getWeeklyOverview(adapter, '2026-12-14');
      expect(overview.goals.find((g) => g.goal_id === mvp.id)?.earned).toBe(0);
    } finally {
      raw.close();
    }
  });

  test('deleteDayMode cascades mode_blocks, promotes default, frees templates, preserves history, and blocks deleting last mode', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);

      // Materialize Wednesday using default Workday mode.
      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 1100);
      const modesBefore = await listDayModes(adapter);
      const workday = modesBefore.find((m) => m.name === 'Workday')!;
      const weekend = modesBefore.find((m) => m.name === 'Weekend')!;
      expect(workday.is_default).toBe(true);
      const workdayBlockCount = (await listModeBlocks(adapter, workday.id)).length;
      expect(workdayBlockCount).toBe(4);

      // Deleting default Workday promotes Weekend, soft-deletes Workday mode_blocks, and frees its templates.
      await deleteDayMode(adapter, workday.id, 1200);
      const modesAfter = await listDayModes(adapter);
      expect(modesAfter).toHaveLength(1);
      expect(modesAfter[0].id).toBe(weekend.id);
      expect(modesAfter[0].is_default).toBe(true);
      expect(await listModeBlocks(adapter, workday.id)).toHaveLength(0);

      // Historical Wednesday schedule and blocks stay intact.
      const wedAfter = await getOrCreateDaySchedule(adapter, '2026-12-16', 1300);
      expect(wedAfter.blocks).toHaveLength(wed.blocks.length);

      // Templates formerly used only by Workday can now be deleted cleanly.
      const templates = await listBlockTemplates(adapter);
      const deepWorkTpl = templates.find((t) => t.title === 'Deep Work')!;
      await deleteBlockTemplate(adapter, deepWorkTpl.id, 1400);
      expect((await listBlockTemplates(adapter)).some((t) => t.id === deepWorkTpl.id)).toBe(false);

      // Deleting the last remaining Day Mode fails with LastModeError.
      await expect(deleteDayMode(adapter, weekend.id, 1500)).rejects.toBeInstanceOf(LastModeError);
    } finally {
      raw.close();
    }
  });

  test('todaySources loads area metadata and updates weeklyGoalPercent/nextMilestone when assigning or clearing a goal', async () => {
    const { adapter, raw } = createMemoryDb();
    const map = new Map<string, string>([
      [
        SESSION,
        JSON.stringify({
          project: PROJECT,
          access_token: 'tok-1',
          refresh_token: 'ref-1',
          expires_in: 3600,
          expires_at: 9_999_999_999,
          user: { id: 'u-1', email: 'test@example.com', is_anonymous: false },
        }),
      ],
    ]);
    const store = {
      get: (k: string) => map.get(k) ?? null,
      set: (k: string, v: string) => map.set(k, v),
      forget: (k: string) => map.delete(k),
      has: (k: string) => map.has(k),
      exclusive: async <T,>(_n: string, w: () => Promise<T>) => w(),
    } as unknown as Store;
    const storage = {
      sqlite: {
        open: async () => ({
          execute: adapter.execute,
          query: adapter.query,
          transaction: adapter.transaction,
          close: async () => {},
        }),
      },
    } as unknown as Parameters<typeof todaySources.loadTodayView>[2];

    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const minuteTick = Math.floor(Date.parse('2026-12-16T14:00:00Z') / 60_000);

      let view = await todaySources.loadTodayView(['2026-12-16', 0, minuteTick, 'en'], store, storage);
      const deepWork = view.blocks.find((b) => b.title === 'Deep Work')!;
      const mvpGoal = view.goals.find((g) => g.title === 'Ship Core Product MVP')!;
      expect(deepWork.goalId).toBe('');
      expect(deepWork.areaLabel).toBe('Work');
      expect(deepWork.areaId).toBe(mvpGoal.areaId);
      expect(view.weeklyGoalPercent).toBe(0);

      await todaySources.setBlockStatus(
        [deepWork.id, 'done', 120, mvpGoal.id, '', '', Date.parse('2026-12-16T15:00:00Z')],
        store,
        storage,
      );
      view = await todaySources.loadTodayView(['2026-12-16', 0, minuteTick, 'en'], store, storage);
      expect(view.blocks.find((b) => b.id === deepWork.id)?.goalId).toBe(mvpGoal.id);
      expect(view.weeklyGoalPercent).toBe(8);

      // Clearing goal back to empty string resets weekly progress.
      await todaySources.setBlockStatus(
        [deepWork.id, 'done', 120, '', '', '', Date.parse('2026-12-16T15:05:00Z')],
        store,
        storage,
      );
      view = await todaySources.loadTodayView(['2026-12-16', 0, minuteTick, 'en'], store, storage);
      expect(view.blocks.find((b) => b.id === deepWork.id)?.goalId).toBe('');
      expect(view.weeklyGoalPercent).toBe(0);
    } finally {
      raw.close();
    }
  });

  test('kaizenSources returns 4/12/24-week SVG trend coordinates and averages', async () => {
    const { adapter, raw } = createMemoryDb();
    const map = new Map<string, string>([
      [
        SESSION,
        JSON.stringify({
          project: PROJECT,
          access_token: 'tok-1',
          refresh_token: 'ref-1',
          expires_in: 3600,
          expires_at: 9_999_999_999,
          user: { id: 'u-1', email: 'test@example.com', is_anonymous: false },
        }),
      ],
    ]);
    const store = {
      get: (k: string) => map.get(k) ?? null,
      set: (k: string, v: string) => map.set(k, v),
      forget: (k: string) => map.delete(k),
      has: (k: string) => map.has(k),
      exclusive: async <T,>(_n: string, w: () => Promise<T>) => w(),
    } as unknown as Store;
    const storage = {
      sqlite: {
        open: async () => ({
          execute: adapter.execute,
          query: adapter.query,
          transaction: adapter.transaction,
          close: async () => {},
        }),
      },
    } as unknown as Parameters<typeof kaizenSources.loadKaizenView>[2];

    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 1100);
      await updateBlockStatus(adapter, wed.blocks[0].id, 'done', 120, null, '', 1200);

      for (const win of [4, 12, 24] as const) {
        const kv = await kaizenSources.loadKaizenView(['2026-12-16', win, 'en', 1300], store, storage);
        expect(kv.trend.windowWeeks).toBe(win);
        expect(kv.trend.points).toHaveLength(win);
        expect(kv.trend.blocksPath.startsWith('M ')).toBe(true);
        expect(kv.trend.totalHoursLabel).toBe('2h');
        expect(kv.trend.activeWeeks).toBe(1);
      }
    } finally {
      raw.close();
    }
  });

  test('migrates v4 SQLite DB incrementally to v5 with goals.sort_order backfill', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await adapter.transaction([
        {
          sql: `CREATE TABLE goals (
            id TEXT PRIMARY KEY, user_id TEXT NULL, title TEXT NOT NULL, area_id TEXT NOT NULL,
            area TEXT NOT NULL, target_unit TEXT NOT NULL, weekly_target INTEGER NOT NULL,
            target_date TEXT NULL, completed_at INTEGER NULL, archived INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL, deleted_at INTEGER NULL, sync_state TEXT NOT NULL DEFAULT 'pending'
          )`,
        },
        {
          sql: `INSERT INTO goals (id, user_id, title, area_id, area, target_unit, weekly_target, target_date, completed_at, archived, updated_at, deleted_at, sync_state)
                VALUES ('g-b', 'u-1', 'Second', 'a-1', 'Work', 'minutes', 120, NULL, NULL, 0, 2000, NULL, 'synced'),
                       ('g-a', 'u-1', 'First', 'a-1', 'Work', 'minutes', 60, NULL, NULL, 0, 1000, NULL, 'synced')`,
        },
        { sql: `PRAGMA user_version = 4` },
      ]);
      await migrateDb(adapter);
      const ver = await adapter.query('PRAGMA user_version');
      expect(Number(ver.rows[0][0])).toBe(5);
      const goals = await listGoals(adapter);
      expect(goals.map((g) => [g.id, g.sort_order])).toEqual([
        ['g-a', 0],
        ['g-b', 1],
      ]);
    } finally {
      raw.close();
    }
  });

  test('deleteGoalById unlinks day_blocks, soft-deletes goal, and frees unused area', async () => {
    const { adapter, raw } = createMemoryDb();
    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const tempArea = await createGoalArea(adapter, 'Experiments', 1100);
      const tempGoal = await createGoal(
        adapter,
        { title: 'Test Goal', areaId: tempArea.id, area: '', targetUnit: 'sessions', weeklyTarget: 2 },
        1200,
      );
      const wed = await getOrCreateDaySchedule(adapter, '2026-12-16', 1300);
      await updateBlockStatus(adapter, wed.blocks[0].id, 'done', 120, null, '', 1400, tempGoal.id);

      await expect(deleteGoalArea(adapter, tempArea.id, 1450)).rejects.toBeInstanceOf(AreaInUseError);
      await deleteGoalById(adapter, tempGoal.id, 1500);

      expect((await listGoals(adapter)).some((g) => g.id === tempGoal.id)).toBe(false);
      const wedAfter = await getOrCreateDaySchedule(adapter, '2026-12-16', 1550);
      expect(wedAfter.blocks[0].id).toBe(wed.blocks[0].id);
      expect(wedAfter.blocks[0].goal_id).toBeNull();
      await deleteGoalArea(adapter, tempArea.id, 1600);
      expect((await listGoalAreas(adapter)).some((a) => a.id === tempArea.id)).toBe(false);
    } finally {
      raw.close();
    }
  });

  test('reorderGoals and reorderHabits persist order across Today and Kaizen sources', async () => {
    const { adapter, raw } = createMemoryDb();
    const map = new Map<string, string>([
      [
        SESSION,
        JSON.stringify({
          project: PROJECT,
          access_token: 'tok-1',
          refresh_token: 'ref-1',
          expires_in: 3600,
          expires_at: 9_999_999_999,
          user: { id: 'u-1', email: 'test@example.com', is_anonymous: false },
        }),
      ],
    ]);
    const store = {
      get: (k: string) => map.get(k) ?? null,
      set: (k: string, v: string) => map.set(k, v),
      forget: (k: string) => map.delete(k),
      has: (k: string) => map.has(k),
      exclusive: async <T,>(_n: string, w: () => Promise<T>) => w(),
    } as unknown as Store;
    const storage = {
      sqlite: {
        open: async () => ({
          execute: adapter.execute,
          query: adapter.query,
          transaction: adapter.transaction,
          close: async () => {},
        }),
      },
    } as unknown as Parameters<typeof todaySources.loadTodayView>[2];

    try {
      await migrateDb(adapter);
      await ensureSeeded(adapter, 1000);
      const initialGoals = await listGoals(adapter);
      const initialHabits = await listHabits(adapter);
      await reorderGoals(adapter, initialGoals[2].id, initialGoals[0].id, 2000);
      await reorderHabits(adapter, initialHabits[2].id, initialHabits[0].id, 2000);

      const minuteTick = Math.floor(Date.parse('2026-12-16T14:00:00Z') / 60_000);
      const tv = await todaySources.loadTodayView(['2026-12-16', 0, minuteTick, 'en'], store, storage);
      const kv = await kaizenSources.loadKaizenView(['2026-12-16', 4, 'en', 2100], store, storage);

      expect(tv.weeklyGoals.map((g) => g.goalId)).toEqual([
        initialGoals[2].id,
        initialGoals[0].id,
        initialGoals[1].id,
      ]);
      expect(tv.goals.map((g) => g.id)).toEqual([
        initialGoals[2].id,
        initialGoals[0].id,
        initialGoals[1].id,
      ]);
      expect(tv.habits.map((h) => h.id)).toEqual([
        initialHabits[2].id,
        initialHabits[0].id,
        initialHabits[1].id,
      ]);
      expect(kv.goals.map((g) => g.goalId)).toEqual([
        initialGoals[2].id,
        initialGoals[0].id,
        initialGoals[1].id,
      ]);
      expect(kv.habits.map((h) => h.habitId)).toEqual([
        initialHabits[2].id,
        initialHabits[0].id,
        initialHabits[1].id,
      ]);
    } finally {
      raw.close();
    }
  });
});
