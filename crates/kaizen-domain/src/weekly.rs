//! Reordering math and weekly SMART goal / habit progress rollups.

use std::collections::BTreeSet;

use crate::dates::block_duration_minutes;
use crate::types::{BlockStatus, DayBlock, Goal, GoalTargetUnit, Habit, HabitLog};

/// Moves `source_id` to the original index position of `target_id` inside `ordered_ids`.
pub fn move_id_to_target(ordered_ids: &[String], source_id: &str, target_id: &str) -> Vec<String> {
    if ordered_ids.is_empty() || source_id == target_id {
        return ordered_ids.to_vec();
    }
    let Some(from_idx) = ordered_ids.iter().position(|id| id == source_id) else {
        return ordered_ids.to_vec();
    };
    let Some(to_idx) = ordered_ids.iter().position(|id| id == target_id) else {
        return ordered_ids.to_vec();
    };
    let mut out = ordered_ids.to_vec();
    let item = out.remove(from_idx);
    out.insert(to_idx, item);
    out
}

/// Aggregated weekly progress for one active SMART goal.
#[derive(Debug, Clone, PartialEq)]
pub struct GoalWeeklyProgress {
    pub goal_id: String,
    pub target_unit: GoalTargetUnit,
    pub target: i32,
    pub earned: i32,
    pub partial_count: usize,
    pub ratio: f64,
}

/// Computes weekly progress for all active (non-deleted, non-archived, incomplete) goals.
pub fn compute_weekly_goal_progress(
    goals: &[Goal],
    week_blocks: &[DayBlock],
) -> Vec<GoalWeeklyProgress> {
    let mut active_goals: Vec<&Goal> = goals
        .iter()
        .filter(|g| g.meta.is_active() && !g.archived && g.completed_at.is_none())
        .collect();
    active_goals.sort_by(|a, b| {
        (a.sort_order, a.meta.updated_at, a.meta.id.as_str()).cmp(&(
            b.sort_order,
            b.meta.updated_at,
            b.meta.id.as_str(),
        ))
    });

    active_goals
        .into_iter()
        .map(|goal| {
            let mut earned = 0i32;
            let mut partial_count = 0usize;
            for block in week_blocks {
                if !block.meta.is_active()
                    || block.goal_id.as_deref() != Some(goal.meta.id.as_str())
                {
                    continue;
                }
                match block.status {
                    BlockStatus::Done => match goal.target_unit {
                        GoalTargetUnit::Minutes => {
                            let mins = if block.actual_minutes > 0 {
                                block.actual_minutes
                            } else {
                                block_duration_minutes(block.start_minute, block.end_minute)
                            };
                            earned += mins;
                        }
                        GoalTargetUnit::Sessions => {
                            earned += 1;
                        }
                    },
                    BlockStatus::Partial => {
                        partial_count += 1;
                        if goal.target_unit == GoalTargetUnit::Minutes {
                            earned += block.actual_minutes.max(0);
                        }
                    }
                    BlockStatus::Planned | BlockStatus::Moved | BlockStatus::Skipped => {}
                }
            }
            let ratio = if goal.weekly_target > 0 {
                (f64::from(earned) / f64::from(goal.weekly_target)).min(1.0)
            } else {
                0.0
            };
            GoalWeeklyProgress {
                goal_id: goal.meta.id.clone(),
                target_unit: goal.target_unit,
                target: goal.weekly_target,
                earned,
                partial_count,
                ratio,
            }
        })
        .collect()
}

/// Aggregated weekly progress for one active habit.
#[derive(Debug, Clone, PartialEq)]
pub struct HabitWeeklyProgress {
    pub habit_id: String,
    pub target_days: i32,
    pub completed_days: i32,
    pub ratio: f64,
}

/// Computes weekly consistency progress for all active (non-deleted, non-archived) habits.
pub fn compute_weekly_habit_progress(
    habits: &[Habit],
    week_habit_logs: &[HabitLog],
) -> Vec<HabitWeeklyProgress> {
    let mut active_habits: Vec<&Habit> = habits
        .iter()
        .filter(|h| h.meta.is_active() && !h.archived)
        .collect();
    active_habits.sort_by(|a, b| {
        (a.sort_order, a.meta.updated_at, a.meta.id.as_str()).cmp(&(
            b.sort_order,
            b.meta.updated_at,
            b.meta.id.as_str(),
        ))
    });

    active_habits
        .into_iter()
        .map(|habit| {
            let mut completed_dates = BTreeSet::new();
            for log in week_habit_logs {
                if log.meta.is_active() && log.habit_id == habit.meta.id && log.completed {
                    completed_dates.insert(log.date_key.as_str());
                }
            }
            let completed_days = completed_dates.len() as i32;
            let ratio = if habit.weekly_target_days > 0 {
                (f64::from(completed_days) / f64::from(habit.weekly_target_days)).min(1.0)
            } else {
                0.0
            };
            HabitWeeklyProgress {
                habit_id: habit.meta.id.clone(),
                target_days: habit.weekly_target_days,
                completed_days,
                ratio,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{BlockCategory, BlockColor, SyncMetadata};

    #[test]
    fn move_id_to_target_handles_backward_forward_and_missing_ids() {
        let ids = vec!["a".to_owned(), "b".to_owned(), "c".to_owned()];
        assert_eq!(move_id_to_target(&ids, "c", "a"), vec!["c", "a", "b"]);
        assert_eq!(move_id_to_target(&ids, "a", "c"), vec!["b", "c", "a"]);
        assert_eq!(move_id_to_target(&ids, "a", "a"), vec!["a", "b", "c"]);
        assert_eq!(move_id_to_target(&ids, "missing", "a"), vec!["a", "b", "c"]);
    }

    #[test]
    fn computes_goal_and_habit_progress_with_partial_and_dedup_rules() {
        let goals = vec![
            Goal {
                meta: SyncMetadata::new_pending("g-min".to_owned(), None, 10),
                title: "Minutes".to_owned(),
                area_id: "a1".to_owned(),
                area: "Work".to_owned(),
                target_unit: GoalTargetUnit::Minutes,
                weekly_target: 100,
                target_date: None,
                completed_at: None,
                sort_order: 1,
                archived: false,
            },
            Goal {
                meta: SyncMetadata::new_pending("g-sess".to_owned(), None, 10),
                title: "Sessions".to_owned(),
                area_id: "a1".to_owned(),
                area: "Exercise".to_owned(),
                target_unit: GoalTargetUnit::Sessions,
                weekly_target: 2,
                target_date: None,
                completed_at: None,
                sort_order: 0,
                archived: false,
            },
        ];
        let make_block = |id: &str, goal_id: &str, status: BlockStatus, actual: i32| DayBlock {
            meta: SyncMetadata::new_pending(id.to_owned(), None, 10),
            date_key: "2026-12-28".to_owned(),
            source_mode_block_id: None,
            goal_id: Some(goal_id.to_owned()),
            title: id.to_owned(),
            category: BlockCategory::DeepWork,
            color: BlockColor::Default,
            start_minute: 540,
            end_minute: 600,
            status,
            actual_minutes: actual,
            moved_to_date: None,
            is_overtime: false,
            friction_tag: None,
            friction_note: String::new(),
        };
        let blocks = vec![
            make_block("b1", "g-min", BlockStatus::Done, 0), // falls back to 60 min
            make_block("b2", "g-min", BlockStatus::Partial, 25),
            make_block("b3", "g-sess", BlockStatus::Done, 30),
            make_block("b4", "g-sess", BlockStatus::Partial, 30), // does not count session
        ];
        let gp = compute_weekly_goal_progress(&goals, &blocks);
        assert_eq!(gp[0].goal_id, "g-sess");
        assert_eq!(gp[0].earned, 1);
        assert_eq!(gp[0].partial_count, 1);
        assert!((gp[0].ratio - 0.5).abs() < f64::EPSILON);

        assert_eq!(gp[1].goal_id, "g-min");
        assert_eq!(gp[1].earned, 85);
        assert!((gp[1].ratio - 0.85).abs() < f64::EPSILON);

        let habits = vec![Habit {
            meta: SyncMetadata::new_pending("h1".to_owned(), None, 10),
            title: "Hydrate".to_owned(),
            weekly_target_days: 2,
            sort_order: 0,
            archived: false,
        }];
        let logs = vec![
            HabitLog {
                meta: SyncMetadata::new_pending("l1".to_owned(), None, 10),
                habit_id: "h1".to_owned(),
                date_key: "2026-12-28".to_owned(),
                completed: true,
            },
            HabitLog {
                meta: SyncMetadata::new_pending("l2".to_owned(), None, 10),
                habit_id: "h1".to_owned(),
                date_key: "2026-12-28".to_owned(),
                completed: true,
            },
        ];
        let hp = compute_weekly_habit_progress(&habits, &logs);
        assert_eq!(hp[0].completed_days, 1);
        assert!((hp[0].ratio - 0.5).abs() < f64::EPSILON);
    }
}
