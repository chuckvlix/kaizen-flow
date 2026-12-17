import { blockDurationMinutes } from './dates.ts';
import { getNextMilestone } from './schedule.ts';
import type {
  DayBlock,
  Goal,
  GoalMilestone,
  Habit,
  HabitLog,
  WeeklyGoalProgress,
  WeeklyHabitProgress,
} from './types.ts';

/** Compute earned weekly progress per active Goal across all blocks in an ISO week. */
export function computeWeeklyGoalProgress(
  goals: Goal[],
  milestones: GoalMilestone[],
  weekBlocks: DayBlock[],
): WeeklyGoalProgress[] {
  const activeGoals = goals.filter((g) => g.deleted_at === null && !g.archived);
  const activeBlocks = weekBlocks.filter((b) => b.deleted_at === null && b.goal_id !== null);

  return activeGoals.map((goal) => {
    const goalBlocks = activeBlocks.filter((b) => b.goal_id === goal.id);
    let earned = 0;
    let partialCount = 0;

    for (const block of goalBlocks) {
      if (block.status === 'done') {
        earned +=
          goal.target_unit === 'minutes'
            ? block.actual_minutes > 0
              ? block.actual_minutes
              : blockDurationMinutes(block.start_minute, block.end_minute)
            : 1;
      } else if (block.status === 'partial') {
        partialCount += 1;
        if (goal.target_unit === 'minutes') {
          earned += Math.max(0, block.actual_minutes);
        }
      }
      // `planned`, `moved`, and `skipped` contribute 0 without penalty.
    }

    const ratio = goal.weekly_target > 0 ? Math.min(1, earned / goal.weekly_target) : 0;
    const nextMilestone = goal.has_milestones ? getNextMilestone(milestones, goal.id) : null;

    return {
      goal_id: goal.id,
      title: goal.title,
      area: goal.area,
      target_unit: goal.target_unit,
      weekly_target: goal.weekly_target,
      earned,
      partial_count: partialCount,
      ratio,
      next_milestone_title: nextMilestone?.title ?? null,
    };
  });
}

/** Compute weekly completion ratio for each active unscheduled Habit. */
export function computeWeeklyHabitProgress(
  habits: Habit[],
  weekHabitLogs: HabitLog[],
): WeeklyHabitProgress[] {
  const activeHabits = habits
    .filter((h) => h.deleted_at === null && !h.archived)
    .sort((a, b) => a.sort_order - b.sort_order);

  return activeHabits.map((habit) => {
    const completedDates = new Set(
      weekHabitLogs
        .filter((l) => l.deleted_at === null && l.habit_id === habit.id && l.completed)
        .map((l) => l.date_key),
    );
    const completedDays = completedDates.size;
    const ratio =
      habit.weekly_target_days > 0 ? Math.min(1, completedDays / habit.weekly_target_days) : 0;

    return {
      habit_id: habit.id,
      title: habit.title,
      weekly_target_days: habit.weekly_target_days,
      completed_days: completedDays,
      ratio,
    };
  });
}
