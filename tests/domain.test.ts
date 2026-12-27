import { describe, expect, test } from 'bun:test';
import {
  addDays,
  blockDurationMinutes,
  formatMinute,
  getIsoWeekDates,
  getIsoWeekStart,
  getWeekday,
  normalizeOptionalDateKey,
  parseDateKey,
} from '../src/domain/dates.ts';
import { computeMultiWeekKaizenTrend, computeWeeklyKaizenSummary } from '../src/domain/kaizen.ts';
import {
  computeNonOverlappingMove,
  computeNonOverlappingResizeEnd,
  computeNonOverlappingResizeStart,
  createDayInstance,
  findOverlappingBlock,
  materializeDayBlocks,
  planModeSwitch,
  planMoveBlockToDate,
  selectModeForDate,
  snapMinuteTo5,
} from '../src/domain/schedule.ts';
import { buildStarterSeed } from '../src/domain/seed.ts';
import { evaluateShutdownState, requiresOvertimeConfirmation } from '../src/domain/shutdown.ts';
import type { DayBlock, DayInstance, HabitLog } from '../src/domain/types.ts';
import { computeWeeklyGoalProgress, computeWeeklyHabitProgress, moveIdToTarget } from '../src/domain/weekly.ts';

function seqId(): () => string {
  let i = 0;
  return () => `id-${++i}`;
}

describe('dates utilities', () => {
  test('ISO week starts on Monday across weekday boundaries', () => {
    expect(getWeekday('2026-12-16')).toBe(3); // Wednesday
    expect(getIsoWeekStart('2026-12-16')).toBe('2026-12-14'); // Monday
    expect(getIsoWeekStart('2026-12-20')).toBe('2026-12-14'); // Sunday stays in same ISO week
    expect(getIsoWeekDates('2026-12-16')).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(formatMinute(8 * 60 + 30)).toBe('08:30');
  });

  test('normalizeOptionalDateKey handles blank, valid dates, and invalid dates', () => {
    expect(normalizeOptionalDateKey('')).toEqual({ ok: true, value: null });
    expect(normalizeOptionalDateKey('   ')).toEqual({ ok: true, value: null });
    expect(normalizeOptionalDateKey(null)).toEqual({ ok: true, value: null });
    expect(normalizeOptionalDateKey(' 2027-01-15 ')).toEqual({ ok: true, value: '2027-01-15' });
    expect(normalizeOptionalDateKey('2026-02-30')).toEqual({ ok: false });
    expect(normalizeOptionalDateKey('15/01/2027')).toEqual({ ok: false });
    expect(blockDurationMinutes(510, 630)).toBe(120);
  });

  test('JD-S3: parseDateKey rejects non-existent calendar dates', () => {
    expect(() => parseDateKey('2026-02-30')).toThrow('Non-existent calendar date');
    expect(() => parseDateKey('2026-02-29')).toThrow('Non-existent calendar date');
    expect(() => parseDateKey('2024-02-29')).not.toThrow();
  });
});

describe('schedule materialization & flexible instances', () => {
  test('selects matching weekday mode and materializes independent day blocks', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);

    const wednesdayMode = selectModeForDate(seed.dayModes, '2026-12-16');
    const saturdayMode = selectModeForDate(seed.dayModes, '2026-12-19');
    expect(wednesdayMode?.name).toBe('Workday');
    expect(saturdayMode?.name).toBe('Weekend');

    const workdayBlocks = seed.modeBlocks.filter((b) => b.mode_id === wednesdayMode?.id);
    const materialized = materializeDayBlocks(workdayBlocks, '2026-12-16', 2000, nextId);
    expect(materialized).toHaveLength(4);
    expect(materialized.every((b) => b.status === 'planned' && b.sync_state === 'pending')).toBe(
      true,
    );
  });

  test('switching mode preserves completed and custom blocks while replacing unstarted template blocks', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);
    const workday = seed.dayModes[0];
    const weekend = seed.dayModes[1];
    const workdayModeBlocks = seed.modeBlocks.filter((b) => b.mode_id === workday.id);
    const weekendModeBlocks = seed.modeBlocks.filter((b) => b.mode_id === weekend.id);

    const initial = materializeDayBlocks(workdayModeBlocks, '2026-12-16', 2000, nextId);
    initial[0].status = 'done';
    initial[0].actual_minutes = 120;
    const customBlock: DayBlock = {
      ...initial[0],
      id: nextId(),
      source_mode_block_id: null,
      title: 'Urgent Dentist Errand',
      category: 'custom',
      status: 'planned',
      actual_minutes: 0,
    };

    const { deletedBlockIds, createdBlocks } = planModeSwitch(
      [...initial, customBlock],
      weekendModeBlocks,
      '2026-12-16',
      3000,
      nextId,
    );

    // Only the 3 unstarted template blocks are removed; done block + custom block remain untouched.
    expect(deletedBlockIds).toEqual([initial[1].id, initial[2].id, initial[3].id]);
    expect(createdBlocks).toHaveLength(weekendModeBlocks.length);
  });

  test('moving a block to tomorrow preserves its duration and never modifies mode templates', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);
    const templateCount = seed.modeBlocks.length;
    const workdayBlocks = seed.modeBlocks.filter((b) => b.mode_id === seed.dayModes[0].id);
    const todayBlocks = materializeDayBlocks(workdayBlocks, '2026-12-16', 2000, nextId);

    const exerciseBlock = { ...todayBlocks.find((b) => b.category === 'exercise')!, goal_id: seed.goals[2].id };
    const { updatedSource, createdTarget } = planMoveBlockToDate(
      exerciseBlock,
      '2026-12-17',
      'unexpected_errand',
      'Had to pick up package',
      3000,
      nextId,
    );

    expect(updatedSource.status).toBe('moved');
    expect(updatedSource.moved_to_date).toBe('2026-12-17');
    expect(updatedSource.friction_tag).toBe('unexpected_errand');
    expect(createdTarget.date_key).toBe('2026-12-17');
    expect(createdTarget.status).toBe('planned');
    expect(createdTarget.source_mode_block_id).toBeNull();
    expect(createdTarget.goal_id).toBe(exerciseBlock.goal_id);
    expect(blockDurationMinutes(createdTarget.start_minute, createdTarget.end_minute)).toBe(60);
    expect(seed.modeBlocks).toHaveLength(templateCount);
  });

  test('materializeDayBlocks always sets goal_id to null even when a legacy mode block has a goal_id', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);
    const legacyModeBlocks = seed.modeBlocks
      .filter((b) => b.mode_id === seed.dayModes[0].id)
      .map((b, i) => (i === 0 ? { ...b, goal_id: seed.goals[0].id } : b));

    const materialized = materializeDayBlocks(legacyModeBlocks, '2026-12-16', 2000, nextId);
    expect(materialized.every((b) => b.goal_id === null)).toBe(true);
  });
});

describe('weekly goals, habits, shutdown & kaizen', () => {
  test('computes hybrid weekly goal progress (minutes, partial minutes, sessions, target_date) and excludes completed goals', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);
    const [mvpGoal, readingGoal, exerciseGoal] = seed.goals;

    const weekBlocks: DayBlock[] = [
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-14',
        source_mode_block_id: null,
        goal_id: mvpGoal.id,
        title: 'Deep Work',
        category: 'deep_work',
        color: 'obsidian',
        start_minute: 510,
        end_minute: 630,
        status: 'done',
        actual_minutes: 120,
        moved_to_date: null,
        is_overtime: false,
        friction_tag: null,
        friction_note: '',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-15',
        source_mode_block_id: null,
        goal_id: mvpGoal.id,
        title: 'Deep Work',
        category: 'deep_work',
        color: 'obsidian',
        start_minute: 510,
        end_minute: 630,
        status: 'partial',
        actual_minutes: 60,
        moved_to_date: null,
        is_overtime: false,
        friction_tag: 'interruption',
        friction_note: '',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-15',
        source_mode_block_id: null,
        goal_id: readingGoal.id,
        title: 'Reading',
        category: 'study',
        color: 'steel',
        start_minute: 960,
        end_minute: 1020,
        status: 'skipped',
        actual_minutes: 0,
        moved_to_date: null,
        is_overtime: false,
        friction_tag: 'low_energy',
        friction_note: '',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-16',
        source_mode_block_id: null,
        goal_id: exerciseGoal.id,
        title: 'Workout',
        category: 'exercise',
        color: 'slate',
        start_minute: 750,
        end_minute: 810,
        status: 'done',
        actual_minutes: 60,
        moved_to_date: null,
        is_overtime: false,
        friction_tag: null,
        friction_note: '',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
    ];

    const progress = computeWeeklyGoalProgress(seed.goals, weekBlocks);
    const mvpProg = progress.find((p) => p.goal_id === mvpGoal.id)!;
    const readProg = progress.find((p) => p.goal_id === readingGoal.id)!;
    const exProg = progress.find((p) => p.goal_id === exerciseGoal.id)!;

    expect(mvpProg.earned).toBe(180);
    expect(mvpProg.partial_count).toBe(1);
    expect(mvpProg.target_date).toBe(mvpGoal.target_date);
    expect(readProg.earned).toBe(0);
    expect(exProg.earned).toBe(1);
    expect(exProg.ratio).toBe(0.25);

    const completedGoals = seed.goals.map((g, i) => (i === 0 ? { ...g, completed_at: 5000 } : g));
    expect(computeWeeklyGoalProgress(completedGoals, weekBlocks).some((p) => p.goal_id === mvpGoal.id)).toBe(false);

    const habitLogs: HabitLog[] = [
      {
        id: nextId(),
        user_id: null,
        habit_id: seed.habits[0].id,
        date_key: '2026-12-14',
        completed: true,
        updated_at: 1000,
        deleted_at: null,
        sync_state: 'pending',
      },
      {
        id: nextId(),
        user_id: null,
        habit_id: seed.habits[0].id,
        date_key: '2026-12-15',
        completed: true,
        updated_at: 1000,
        deleted_at: null,
        sync_state: 'pending',
      },
    ];
    const habitProg = computeWeeklyHabitProgress(seed.habits, habitLogs);
    expect(habitProg[0].completed_days).toBe(2);

    expect(moveIdToTarget(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(moveIdToTarget(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(moveIdToTarget(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'b', 'c']);
    expect(moveIdToTarget(['a', 'b', 'c'], 'missing', 'a')).toEqual(['a', 'b', 'c']);
    const reordered = seed.goals.map((g, i) => ({ ...g, sort_order: i === 2 ? 0 : i + 1 }));
    expect(computeWeeklyGoalProgress(reordered, weekBlocks).map((p) => p.goal_id)).toEqual([
      exerciseGoal.id,
      mvpGoal.id,
      readingGoal.id,
    ]);
  });

  test('evaluates guided soft shutdown & overtime warning while excluding rest blocks', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);
    const workday = seed.dayModes[0];
    const instance: DayInstance = createDayInstance('2026-12-16', workday, 1000, nextId);
    const blocks = materializeDayBlocks(
      seed.modeBlocks.filter((b) => b.mode_id === workday.id),
      '2026-12-16',
      1000,
      nextId,
    );

    const beforeShutdown = evaluateShutdownState(instance, blocks, 18 * 60 + 30);
    expect(beforeShutdown.is_shutdown_active).toBe(false);
    expect(requiresOvertimeConfirmation(instance, 18 * 60 + 30, 'deep_work')).toBe(false);

    const afterShutdown = evaluateShutdownState(instance, blocks, 19 * 60 + 5);
    expect(afterShutdown.is_shutdown_active).toBe(true);
    // Only productive planned blocks appear (rest block is excluded)
    expect(afterShutdown.pending_productive_blocks.every((b) => b.category !== 'rest')).toBe(true);
    expect(afterShutdown.pending_productive_blocks).toHaveLength(3);

    expect(requiresOvertimeConfirmation(instance, 19 * 60 + 5, 'deep_work')).toBe(true);
    expect(requiresOvertimeConfirmation(instance, 19 * 60 + 5, 'rest')).toBe(false);
  });

  test('computes weekly Kaizen summary with overtime and sorted friction tags', () => {
    const nextId = seqId();
    const seed = buildStarterSeed(1000, nextId);
    const weekBlocks: DayBlock[] = [
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-16',
        source_mode_block_id: null,
        goal_id: seed.goals[0].id,
        title: 'Release hotfix',
        category: 'deep_work',
        color: 'obsidian',
        start_minute: 1170,
        end_minute: 1230,
        status: 'done',
        actual_minutes: 60,
        moved_to_date: null,
        is_overtime: true,
        friction_tag: 'urgent_deadline',
        friction_note: 'Client release',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-16',
        source_mode_block_id: null,
        goal_id: seed.goals[1].id,
        title: 'Reading',
        category: 'study',
        color: 'steel',
        start_minute: 960,
        end_minute: 1020,
        status: 'moved',
        actual_minutes: 0,
        moved_to_date: '2026-12-17',
        is_overtime: false,
        friction_tag: 'urgent_deadline',
        friction_note: '',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
      {
        id: nextId(),
        user_id: null,
        date_key: '2026-12-15',
        source_mode_block_id: null,
        goal_id: seed.goals[1].id,
        title: 'Reading',
        category: 'study',
        color: 'steel',
        start_minute: 960,
        end_minute: 1020,
        status: 'partial',
        actual_minutes: 25,
        moved_to_date: null,
        is_overtime: false,
        friction_tag: 'low_energy',
        friction_note: '',
        updated_at: 2000,
        deleted_at: null,
        sync_state: 'pending',
      },
    ];

    const summary = computeWeeklyKaizenSummary(
      '2026-12-14',
      seed.goals,
      seed.habits,
      weekBlocks,
      [],
    );

    expect(summary.overtime_blocks).toBe(1);
    expect(summary.overtime_minutes).toBe(60);
    expect(summary.moved_blocks).toBe(1);

    const trend = computeMultiWeekKaizenTrend('2026-12-14', 4, seed.habits, weekBlocks, []);
    expect(trend.weeks).toHaveLength(4);
    expect(trend.weeks[3].week_start_key).toBe('2026-12-14');
    expect(trend.weeks[3].productive_minutes).toBe(85);
    expect(trend.active_weeks).toBe(1);
    expect(trend.total_productive_minutes).toBe(85);
    expect(computeMultiWeekKaizenTrend('2026-12-14', 12, seed.habits, [], []).weeks).toHaveLength(12);
    expect(computeMultiWeekKaizenTrend('2026-12-14', 24, seed.habits, [], []).weeks).toHaveLength(24);
    expect(summary.partial_blocks).toBe(1);
    expect(summary.friction_stats).toEqual([
      { tag: 'urgent_deadline', count: 2 },
      { tag: 'low_energy', count: 1 },
    ]);
  });

  test('findOverlappingBlock detects overlaps, allows adjacent intervals, and ignores excludeId', () => {
    const blocks = [
      { id: 'b1', title: 'Deep Work', start_minute: 9 * 60, end_minute: 10 * 60 },
      { id: 'b2', title: 'Review', start_minute: 11 * 60, end_minute: 12 * 60 },
    ];
    expect(findOverlappingBlock(blocks, 8 * 60, 9 * 60)).toBeNull();
    expect(findOverlappingBlock(blocks, 10 * 60, 11 * 60)).toBeNull();
    expect(findOverlappingBlock(blocks, 9 * 60 + 30, 10 * 60 + 30)?.id).toBe('b1');
    expect(findOverlappingBlock(blocks, 9 * 60 + 15, 9 * 60 + 45)?.id).toBe('b1');
    expect(findOverlappingBlock(blocks, 9 * 60, 10 * 60)?.id).toBe('b1');
    expect(findOverlappingBlock(blocks, 8 * 60, 13 * 60)?.id).toBe('b1');
    expect(findOverlappingBlock(blocks, 9 * 60 + 30, 10 * 60 + 30, 'b1')).toBeNull();
  });

  test('timeline drag and resize helpers snap to 5-min steps and prevent overlap', () => {
    expect(snapMinuteTo5(62)).toBe(60);
    expect(snapMinuteTo5(63)).toBe(65);
    expect(snapMinuteTo5(-10)).toBe(0);
    expect(snapMinuteTo5(1450)).toBe(1440);

    const blocks = [
      { id: 'a', title: 'Morning', start_minute: 8 * 60, end_minute: 9 * 60 },
      { id: 'b', title: 'Midday', start_minute: 10 * 60, end_minute: 11 * 60 },
      { id: 'c', title: 'Afternoon', start_minute: 13 * 60, end_minute: 14 * 60 },
    ];

    // Drag a slightly down: clamps right against b (09:00–10:00).
    expect(computeNonOverlappingMove(blocks, 'a', 8 * 60, 9 * 60, 75)).toEqual({
      startMinute: 9 * 60,
      endMinute: 10 * 60,
    });

    // Drag a far past b: jumps into free slot after b (11:00–12:00).
    expect(computeNonOverlappingMove(blocks, 'a', 8 * 60, 9 * 60, 180)).toEqual({
      startMinute: 11 * 60,
      endMinute: 12 * 60,
    });

    // Drag a past midnight start clamps to 0.
    expect(computeNonOverlappingMove(blocks, 'a', 8 * 60, 9 * 60, -600)).toEqual({
      startMinute: 0,
      endMinute: 60,
    });

    // Drag c past end-of-day clamps to 1440.
    expect(computeNonOverlappingMove(blocks, 'c', 13 * 60, 14 * 60, 12 * 60)).toEqual({
      startMinute: 23 * 60,
      endMinute: 24 * 60,
    });

    // Resize start of b upward stops at a's end (09:00); downward enforces 5-min min duration.
    expect(computeNonOverlappingResizeStart(blocks, 'b', 10 * 60, 11 * 60, -120)).toEqual({
      startMinute: 9 * 60,
      endMinute: 11 * 60,
    });
    expect(computeNonOverlappingResizeStart(blocks, 'b', 10 * 60, 11 * 60, 90)).toEqual({
      startMinute: 11 * 60 - 5,
      endMinute: 11 * 60,
    });

    // Resize end of b downward stops at c's start (13:00); upward enforces 5-min min duration.
    expect(computeNonOverlappingResizeEnd(blocks, 'b', 10 * 60, 11 * 60, 180)).toEqual({
      startMinute: 10 * 60,
      endMinute: 13 * 60,
    });
    expect(computeNonOverlappingResizeEnd(blocks, 'b', 10 * 60, 11 * 60, -90)).toEqual({
      startMinute: 10 * 60,
      endMinute: 10 * 60 + 5,
    });

    // Resize snaps to 5-min increments.
    expect(computeNonOverlappingResizeEnd(blocks, 'b', 10 * 60, 11 * 60, 17)).toEqual({
      startMinute: 10 * 60,
      endMinute: 11 * 60 + 15,
    });
  });
});
