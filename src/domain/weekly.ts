import { blockDurationMinutes } from './dates.ts';
import type {
  DayBlock,
  Goal,
  Habit,
  HabitLog,
  WeeklyGoalProgress,
  WeeklyHabitProgress,
} from './types.ts';

/** Reorder an ID list by removing `sourceId` and inserting it at `targetId`'s position. */
export function moveIdToTarget(
  orderedIds: readonly string[],
  sourceId: string,
  targetId: string,
): string[] {
  if (!sourceId || !targetId || sourceId === targetId) {
    return [...orderedIds];
  }
  const fromIdx = orderedIds.indexOf(sourceId);
  const toIdx = orderedIds.indexOf(targetId);
  if (fromIdx === -1 || toIdx === -1) {
    return [...orderedIds];
  }
  const next = [...orderedIds];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/** Compute earned weekly progress per active (non-archived, non-completed) Goal across an ISO week. */
export function computeWeeklyGoalProgress(
  goals: Goal[],
  weekBlocks: DayBlock[],
): WeeklyGoalProgress[] {
  const activeGoals = goals
    .filter((g) => g.deleted_at === null && !g.archived && g.completed_at === null)
    .sort((a, b) => a.sort_order - b.sort_order || a.updated_at - b.updated_at || a.id.localeCompare(b.id));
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

    return {
      goal_id: goal.id,
      title: goal.title,
      area: goal.area,
      target_unit: goal.target_unit,
      weekly_target: goal.weekly_target,
      earned,
      partial_count: partialCount,
      ratio,
      target_date: goal.target_date,
      completed_at: goal.completed_at,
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
