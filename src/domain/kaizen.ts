import { blockDurationMinutes } from './dates.ts';
import type {
  DayBlock,
  FrictionStat,
  FrictionTag,
  Goal,
  GoalMilestone,
  Habit,
  HabitLog,
  WeeklyKaizenSummary,
} from './types.ts';
import { computeWeeklyGoalProgress, computeWeeklyHabitProgress } from './weekly.ts';

/** Aggregate weekly execution, overtime load, and Kaizen friction signals. */
export function computeWeeklyKaizenSummary(
  weekStartKey: string,
  goals: Goal[],
  milestones: GoalMilestone[],
  habits: Habit[],
  weekBlocks: DayBlock[],
  weekHabitLogs: HabitLog[],
): WeeklyKaizenSummary {
  const goalProgress = computeWeeklyGoalProgress(goals, milestones, weekBlocks);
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
