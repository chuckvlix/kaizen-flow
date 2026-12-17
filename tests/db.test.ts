import { Database as BunSqlite } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { SQLCommand, SQLExecution, SQLRows, SQLValue } from '../app.contract.d.ts';
import {
  addAdHocBlock,
  completeDayShutdown,
  ensureSeeded,
  getOrCreateDaySchedule,
  getWeeklyOverview,
  listModeBlocks,
  moveBlockToDate,
  rescheduleBlockTime,
  switchDayMode,
  toggleHabitLog,
  updateBlockStatus,
} from '../src/db/repo.ts';
import { migrateDb, type DbAdapter } from '../src/db/sqlite.ts';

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
      expect(Number(versionRow.rows[0][0])).toBe(1);

      const modeCount = await adapter.query('SELECT COUNT(*) FROM day_modes');
      expect(Number(modeCount.rows[0][0])).toBe(2);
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

      // Mark first block done and second block moved to tomorrow
      const deepWork = wednesday.blocks.find((b) => b.category === 'deep_work')!;
      const exercise = wednesday.blocks.find((b) => b.category === 'exercise')!;
      const study = wednesday.blocks.find((b) => b.category === 'study')!;

      await updateBlockStatus(adapter, deepWork.id, 'done', null, null, '', 3000);
      await updateBlockStatus(adapter, study.id, 'partial', 35, 'low_energy', 'Tired', 3100);
      const movedTarget = await moveBlockToDate(
        adapter,
        exercise.id,
        '2026-12-17',
        'unexpected_errand',
        'Bank errand',
        3200,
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
          goalId: deepWork.goal_id,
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
      const readingGoal = overview.goals.find((g) => g.title === 'Technical Reading')!;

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
});
