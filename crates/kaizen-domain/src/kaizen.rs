//! Weekly Kaizen review summaries and 4/12/24-week trend aggregation.

use std::collections::BTreeMap;

use crate::dates::{add_days, block_duration_minutes, get_iso_week_start};
use crate::types::{
    BlockCategory, BlockStatus, DayBlock, DomainError, FrictionTag, Goal, Habit, HabitLog,
};
use crate::weekly::{compute_weekly_goal_progress, compute_weekly_habit_progress};

/// Count of blocks annotated with a specific [`FrictionTag`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrictionStat {
    pub tag: FrictionTag,
    pub count: usize,
}

/// Aggregated weekly Kaizen metrics for reflection.
#[derive(Debug, Clone, PartialEq)]
pub struct WeeklyKaizenSummary {
    pub week_start_key: String,
    pub overall_goal_ratio: f64,
    pub overall_habit_ratio: f64,
    pub overtime_blocks: usize,
    pub overtime_minutes: i32,
    pub moved_blocks: usize,
    pub skipped_blocks: usize,
    pub partial_blocks: usize,
    pub friction_stats: Vec<FrictionStat>,
}

/// Computes the weekly Kaizen summary across non-deleted blocks and habit logs.
pub fn compute_weekly_kaizen_summary(
    week_start_key: &str,
    goals: &[Goal],
    habits: &[Habit],
    week_blocks: &[DayBlock],
    week_habit_logs: &[HabitLog],
) -> WeeklyKaizenSummary {
    let goal_progress = compute_weekly_goal_progress(goals, week_blocks);
    let overall_goal_ratio = if goal_progress.is_empty() {
        0.0
    } else {
        goal_progress.iter().map(|g| g.ratio).sum::<f64>() / goal_progress.len() as f64
    };

    let habit_progress = compute_weekly_habit_progress(habits, week_habit_logs);
    let overall_habit_ratio = if habit_progress.is_empty() {
        0.0
    } else {
        habit_progress.iter().map(|h| h.ratio).sum::<f64>() / habit_progress.len() as f64
    };

    let mut overtime_blocks = 0usize;
    let mut overtime_minutes = 0i32;
    let mut moved_blocks = 0usize;
    let mut skipped_blocks = 0usize;
    let mut partial_blocks = 0usize;
    let mut friction_counts: BTreeMap<FrictionTag, usize> = BTreeMap::new();

    for block in week_blocks {
        if !block.meta.is_active() {
            continue;
        }
        match block.status {
            BlockStatus::Moved => moved_blocks += 1,
            BlockStatus::Skipped => skipped_blocks += 1,
            BlockStatus::Partial => partial_blocks += 1,
            BlockStatus::Planned | BlockStatus::Done => {}
        }
        if block.is_overtime && matches!(block.status, BlockStatus::Done | BlockStatus::Partial) {
            overtime_blocks += 1;
            let mins = match block.status {
                BlockStatus::Partial => block.actual_minutes.max(0),
                BlockStatus::Done => {
                    if block.actual_minutes > 0 {
                        block.actual_minutes
                    } else {
                        block_duration_minutes(block.start_minute, block.end_minute)
                    }
                }
                _ => 0,
            };
            overtime_minutes += mins;
        }
        if let Some(tag) = block.friction_tag {
            *friction_counts.entry(tag).or_insert(0) += 1;
        }
    }

    let mut friction_stats: Vec<FrictionStat> = friction_counts
        .into_iter()
        .map(|(tag, count)| FrictionStat { tag, count })
        .collect();
    friction_stats.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.tag.as_str().cmp(b.tag.as_str()))
    });

    WeeklyKaizenSummary {
        week_start_key: week_start_key.to_owned(),
        overall_goal_ratio,
        overall_habit_ratio,
        overtime_blocks,
        overtime_minutes,
        moved_blocks,
        skipped_blocks,
        partial_blocks,
        friction_stats,
    }
}

/// Clamps the Kaizen evolution window selector to `4`, `12`, or `24` weeks.
pub const fn normalize_kaizen_window(weeks: u32) -> u32 {
    if weeks >= 24 {
        24
    } else if weeks >= 12 {
        12
    } else {
        4
    }
}

/// Single week bucket inside a [`MultiWeekKaizenTrend`].
#[derive(Debug, Clone, PartialEq)]
pub struct KaizenWeekPoint {
    pub week_start_key: String,
    pub planned_minutes: i32,
    pub productive_minutes: i32,
    pub completed_blocks: usize,
    pub total_blocks: usize,
    pub block_completion_ratio: f64,
    pub habit_consistency_ratio: f64,
    pub is_active: bool,
}

/// Multi-week execution and habit consistency trend (`4`, `12`, or `24` weeks).
#[derive(Debug, Clone, PartialEq)]
pub struct MultiWeekKaizenTrend {
    pub window_weeks: u32,
    pub start_week_key: String,
    pub end_week_key: String,
    pub points: Vec<KaizenWeekPoint>,
    pub active_weeks: usize,
    pub avg_block_percent: i32,
    pub avg_habit_percent: i32,
}

/// Computes the multi-week Kaizen trend ending on the ISO week containing `anchor_week_start_key`.
pub fn compute_multi_week_kaizen_trend(
    anchor_week_start_key: &str,
    window_weeks: u32,
    habits: &[Habit],
    range_blocks: &[DayBlock],
    range_habit_logs: &[HabitLog],
) -> Result<MultiWeekKaizenTrend, DomainError> {
    let normalized = normalize_kaizen_window(window_weeks);
    let anchor_monday = get_iso_week_start(anchor_week_start_key)?;
    let start_monday = add_days(&anchor_monday, -((normalized as i32 - 1) * 7))?;

    let mut blocks_by_week: BTreeMap<String, Vec<&DayBlock>> = BTreeMap::new();
    for block in range_blocks {
        if !block.meta.is_active() || block.category == BlockCategory::Rest {
            continue;
        }
        let week_key = get_iso_week_start(&block.date_key)?;
        blocks_by_week.entry(week_key).or_default().push(block);
    }

    let mut logs_by_week: BTreeMap<String, Vec<HabitLog>> = BTreeMap::new();
    for log in range_habit_logs {
        if !log.meta.is_active() {
            continue;
        }
        let week_key = get_iso_week_start(&log.date_key)?;
        logs_by_week.entry(week_key).or_default().push(log.clone());
    }

    let mut points = Vec::with_capacity(normalized as usize);
    let mut active_weeks = 0usize;
    let mut block_ratio_sum = 0.0f64;
    let mut habit_ratio_sum = 0.0f64;

    for offset in 0..normalized {
        let week_key = add_days(&start_monday, (offset as i32) * 7)?;
        let wk_blocks = blocks_by_week
            .get(&week_key)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let wk_logs = logs_by_week
            .get(&week_key)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut planned_minutes = 0i32;
        let mut productive_minutes = 0i32;
        let mut completed_blocks = 0usize;
        let total_blocks = wk_blocks.len();

        for block in wk_blocks {
            let duration = block_duration_minutes(block.start_minute, block.end_minute);
            if !matches!(block.status, BlockStatus::Moved | BlockStatus::Skipped) {
                planned_minutes += duration;
            }
            match block.status {
                BlockStatus::Done => {
                    completed_blocks += 1;
                    productive_minutes += if block.actual_minutes > 0 {
                        block.actual_minutes
                    } else {
                        duration
                    };
                }
                BlockStatus::Partial => {
                    completed_blocks += 1;
                    productive_minutes += block.actual_minutes.max(0);
                }
                BlockStatus::Planned | BlockStatus::Moved | BlockStatus::Skipped => {}
            }
        }

        let block_completion_ratio = if planned_minutes > 0 {
            (f64::from(productive_minutes) / f64::from(planned_minutes)).min(1.0)
        } else {
            0.0
        };

        let habit_progress = compute_weekly_habit_progress(habits, wk_logs);
        let habit_consistency_ratio = if habit_progress.is_empty() {
            0.0
        } else {
            habit_progress.iter().map(|h| h.ratio).sum::<f64>() / habit_progress.len() as f64
        };

        let is_active =
            planned_minutes > 0 || productive_minutes > 0 || wk_logs.iter().any(|l| l.completed);
        if is_active {
            active_weeks += 1;
            block_ratio_sum += block_completion_ratio;
            habit_ratio_sum += habit_consistency_ratio;
        }

        points.push(KaizenWeekPoint {
            week_start_key: week_key,
            planned_minutes,
            productive_minutes,
            completed_blocks,
            total_blocks,
            block_completion_ratio,
            habit_consistency_ratio,
            is_active,
        });
    }

    let avg_block_percent = if active_weeks > 0 {
        ((block_ratio_sum / active_weeks as f64) * 100.0).round() as i32
    } else {
        0
    };
    let avg_habit_percent = if active_weeks > 0 {
        ((habit_ratio_sum / active_weeks as f64) * 100.0).round() as i32
    } else {
        0
    };

    Ok(MultiWeekKaizenTrend {
        window_weeks: normalized,
        start_week_key: start_monday,
        end_week_key: anchor_monday,
        points,
        active_weeks,
        avg_block_percent,
        avg_habit_percent,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{BlockColor, SyncMetadata};

    #[test]
    fn summarizes_overtime_and_sorts_friction_stats() {
        let make_block = |id: &str,
                          status: BlockStatus,
                          overtime: bool,
                          actual: i32,
                          tag: Option<FrictionTag>| {
            DayBlock {
                meta: SyncMetadata::new_pending(id.to_owned(), None, 100),
                date_key: "2026-12-28".to_owned(),
                source_mode_block_id: None,
                goal_id: None,
                title: id.to_owned(),
                category: BlockCategory::DeepWork,
                color: BlockColor::Default,
                start_minute: 540,
                end_minute: 600,
                status,
                actual_minutes: actual,
                moved_to_date: None,
                is_overtime: overtime,
                friction_tag: tag,
                friction_note: String::new(),
            }
        };
        let blocks = vec![
            make_block(
                "b1",
                BlockStatus::Done,
                true,
                0,
                Some(FrictionTag::UrgentDeadline),
            ),
            make_block(
                "b2",
                BlockStatus::Partial,
                true,
                20,
                Some(FrictionTag::LowEnergy),
            ),
            make_block(
                "b3",
                BlockStatus::Planned,
                true,
                99,
                Some(FrictionTag::LowEnergy),
            ),
            make_block("b4", BlockStatus::Moved, false, 0, None),
            make_block("b5", BlockStatus::Skipped, false, 0, None),
        ];
        let summary = compute_weekly_kaizen_summary("2026-12-28", &[], &[], &blocks, &[]);
        assert_eq!(summary.overtime_blocks, 2);
        assert_eq!(summary.overtime_minutes, 80);
        assert_eq!(summary.moved_blocks, 1);
        assert_eq!(summary.skipped_blocks, 1);
        assert_eq!(summary.partial_blocks, 1);
        assert_eq!(summary.friction_stats[0].tag, FrictionTag::LowEnergy);
        assert_eq!(summary.friction_stats[0].count, 2);
        assert_eq!(summary.friction_stats[1].tag, FrictionTag::UrgentDeadline);
        assert_eq!(summary.friction_stats[1].count, 1);
    }

    #[test]
    fn computes_multi_week_trend_excluding_rest_and_moved_planned_minutes() {
        let habits = vec![Habit {
            meta: SyncMetadata::new_pending("h1".to_owned(), None, 10),
            title: "Read".to_owned(),
            weekly_target_days: 2,
            sort_order: 0,
            archived: false,
        }];
        let blocks = vec![
            DayBlock {
                meta: SyncMetadata::new_pending("b1".to_owned(), None, 10),
                date_key: "2026-12-28".to_owned(),
                source_mode_block_id: None,
                goal_id: None,
                title: "Work".to_owned(),
                category: BlockCategory::DeepWork,
                color: BlockColor::Obsidian,
                start_minute: 540,
                end_minute: 600,
                status: BlockStatus::Done,
                actual_minutes: 60,
                moved_to_date: None,
                is_overtime: false,
                friction_tag: None,
                friction_note: String::new(),
            },
            DayBlock {
                meta: SyncMetadata::new_pending("b2".to_owned(), None, 10),
                date_key: "2026-12-28".to_owned(),
                source_mode_block_id: None,
                goal_id: None,
                title: "Rest".to_owned(),
                category: BlockCategory::Rest,
                color: BlockColor::Default,
                start_minute: 1140,
                end_minute: 1200,
                status: BlockStatus::Done,
                actual_minutes: 60,
                moved_to_date: None,
                is_overtime: false,
                friction_tag: None,
                friction_note: String::new(),
            },
            DayBlock {
                meta: SyncMetadata::new_pending("b3".to_owned(), None, 10),
                date_key: "2026-12-28".to_owned(),
                source_mode_block_id: None,
                goal_id: None,
                title: "Moved".to_owned(),
                category: BlockCategory::Study,
                color: BlockColor::Steel,
                start_minute: 660,
                end_minute: 720,
                status: BlockStatus::Moved,
                actual_minutes: 0,
                moved_to_date: Some("2026-12-29".to_owned()),
                is_overtime: false,
                friction_tag: None,
                friction_note: String::new(),
            },
        ];
        let logs = vec![HabitLog {
            meta: SyncMetadata::new_pending("l1".to_owned(), None, 10),
            habit_id: "h1".to_owned(),
            date_key: "2026-12-28".to_owned(),
            completed: true,
        }];
        let trend =
            compute_multi_week_kaizen_trend("2026-12-28", 4, &habits, &blocks, &logs).unwrap();
        assert_eq!(trend.window_weeks, 4);
        assert_eq!(trend.active_weeks, 1);
        assert_eq!(trend.avg_block_percent, 100);
        assert_eq!(trend.avg_habit_percent, 50);
        let last = trend.points.last().unwrap();
        assert_eq!(last.total_blocks, 2);
        assert_eq!(last.completed_blocks, 1);
        assert_eq!(last.planned_minutes, 60);
        assert_eq!(last.productive_minutes, 60);

        assert_eq!(normalize_kaizen_window(1), 4);
        assert_eq!(normalize_kaizen_window(12), 12);
        assert_eq!(normalize_kaizen_window(99), 24);
    }
}
