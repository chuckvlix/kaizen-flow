import { addDays, blockDurationMinutes, getIsoWeekStart } from './dates.ts';
import type {
  DayBlock,
  FrictionStat,
  FrictionTag,
  Goal,
  Habit,
  HabitLog,
  KaizenTrendSummary,
  KaizenTrendWeek,
  WeeklyKaizenSummary,
} from './types.ts';
import { computeWeeklyGoalProgress, computeWeeklyHabitProgress } from './weekly.ts';

/** Aggregate weekly execution, overtime load, and Kaizen friction signals. */
export function computeWeeklyKaizenSummary(
  weekStartKey: string,
  goals: Goal[],
  habits: Habit[],
  weekBlocks: DayBlock[],
  weekHabitLogs: HabitLog[],
): WeeklyKaizenSummary {
  const goalProgress = computeWeeklyGoalProgress(goals, weekBlocks);
  const habitProgress = computeWeeklyHabitProgress(habits, weekHabitLogs);

  const overallGoalRatio =
    goalProgress.length > 0
      ? goalProgress.reduce((acc, g) => acc + g.ratio, 0) / goalProgress.length
      : 0;

  const overallHabitRatio =
    habitProgress.length > 0
      ? habitProgress.reduce((acc, h) => acc + h.ratio, 0) / habitProgress.length
      : 0;

  const activeBlocks = weekBlocks.filter((b) => b.deleted_at === null);
  let overtimeBlocks = 0;
  let overtimeMinutes = 0;
  let movedBlocks = 0;
  let skippedBlocks = 0;
  let partialBlocks = 0;
  const frictionCounts = new Map<FrictionTag, number>();

  for (const block of activeBlocks) {
    if (block.is_overtime && (block.status === 'done' || block.status === 'partial')) {
      overtimeBlocks += 1;
      overtimeMinutes +=
        block.status === 'partial'
          ? Math.max(0, block.actual_minutes)
          : block.actual_minutes > 0
            ? block.actual_minutes
            : blockDurationMinutes(block.start_minute, block.end_minute);
    }

    if (block.status === 'moved') movedBlocks += 1;
    if (block.status === 'skipped') skippedBlocks += 1;
    if (block.status === 'partial') partialBlocks += 1;

    if (block.friction_tag !== null) {
      frictionCounts.set(block.friction_tag, (frictionCounts.get(block.friction_tag) ?? 0) + 1);
    }
  }

  const frictionStats: FrictionStat[] = Array.from(frictionCounts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  return {
    week_start_key: weekStartKey,
    goals: goalProgress,
    overall_goal_ratio: overallGoalRatio,
    habits: habitProgress,
    overall_habit_ratio: overallHabitRatio,
    overtime_blocks: overtimeBlocks,
    overtime_minutes: overtimeMinutes,
    moved_blocks: movedBlocks,
    skipped_blocks: skippedBlocks,
    partial_blocks: partialBlocks,
    friction_stats: frictionStats,
  };
}

/** Normalize any window length into one of the supported Kaizen trend ranges (4, 12, or 24 weeks). */
export function normalizeKaizenWindow(weeks: number): 4 | 12 | 24 {
  if (weeks >= 24) return 24;
  if (weeks >= 12) return 12;
  return 4;
}

/**
 * Bucket time blocks and habit logs across `windowWeeks` ordered ISO weeks ending at `anchorWeekStartKey`.
 * Computes block completion ratio (non-rest completed minutes / planned minutes), habit consistency ratio,
 * and total productive minutes per week.
 */
export function computeMultiWeekKaizenTrend(
  anchorWeekStartKey: string,
  windowWeeks: 4 | 12 | 24,
  habits: Habit[],
  rangeBlocks: DayBlock[],
  rangeHabitLogs: HabitLog[],
): KaizenTrendSummary {
  const anchorMonday = getIsoWeekStart(anchorWeekStartKey);
  const startMonday = addDays(anchorMonday, -(windowWeeks - 1) * 7);

  const blocksByWeek = new Map<string, DayBlock[]>();
  for (const b of rangeBlocks) {
    if (b.deleted_at !== null || b.category === 'rest') continue;
    const wk = getIsoWeekStart(b.date_key);
    const list = blocksByWeek.get(wk);
    if (list) list.push(b);
    else blocksByWeek.set(wk, [b]);
  }

  const logsByWeek = new Map<string, HabitLog[]>();
  for (const l of rangeHabitLogs) {
    if (l.deleted_at !== null) continue;
    const wk = getIsoWeekStart(l.date_key);
    const list = logsByWeek.get(wk);
    if (list) list.push(l);
    else logsByWeek.set(wk, [l]);
  }

  const weeks: KaizenTrendWeek[] = [];
  let totalProductiveMinutes = 0;
  let activeWeeks = 0;
  let blockRatioSum = 0;
  let habitRatioSum = 0;

  for (let i = 0; i < windowWeeks; i += 1) {
    const wk = addDays(startMonday, i * 7);
    const wkBlocks = blocksByWeek.get(wk) ?? [];
    const wkLogs = logsByWeek.get(wk) ?? [];

    let plannedMinutes = 0;
    let productiveMinutes = 0;
    let completedBlocks = 0;

    for (const b of wkBlocks) {
      const duration = blockDurationMinutes(b.start_minute, b.end_minute);
      if (b.status !== 'moved' && b.status !== 'skipped') {
        plannedMinutes += duration;
      }
      if (b.status === 'done') {
        productiveMinutes += b.actual_minutes > 0 ? b.actual_minutes : duration;
        completedBlocks += 1;
      } else if (b.status === 'partial') {
        productiveMinutes += Math.max(0, b.actual_minutes);
        completedBlocks += 1;
      }
    }

    const blockCompletionRatio =
      plannedMinutes > 0 ? Math.min(1, productiveMinutes / plannedMinutes) : 0;

    const habitProgress = computeWeeklyHabitProgress(habits, wkLogs);
    const habitConsistencyRatio =
      habitProgress.length > 0
        ? habitProgress.reduce((acc, h) => acc + h.ratio, 0) / habitProgress.length
        : 0;

    const hasHabitActivity = wkLogs.some((l) => l.completed);
    if (plannedMinutes > 0 || productiveMinutes > 0 || hasHabitActivity) {
      activeWeeks += 1;
      blockRatioSum += blockCompletionRatio;
      habitRatioSum += habitConsistencyRatio;
    }

    totalProductiveMinutes += productiveMinutes;
    weeks.push({
      week_start_key: wk,
      block_completion_ratio: blockCompletionRatio,
      habit_consistency_ratio: habitConsistencyRatio,
      productive_minutes: productiveMinutes,
      planned_minutes: plannedMinutes,
      completed_blocks: completedBlocks,
      total_blocks: wkBlocks.length,
    });
  }

  return {
    window_weeks: windowWeeks,
    weeks,
    avg_block_percent: activeWeeks > 0 ? Math.round((blockRatioSum / activeWeeks) * 100) : 0,
    avg_habit_percent: activeWeeks > 0 ? Math.round((habitRatioSum / activeWeeks) * 100) : 0,
    total_productive_minutes: totalProductiveMinutes,
    active_weeks: activeWeeks,
  };
}
