//! Typed UniFFI records and enums shared between `kaizen-ffi` and Kotlin.

use kaizen_app::ports::{SyncEvent, SyncReport};
use kaizen_app::sync::{SyncCycleResult, SyncDirective, SyncStatus};
use kaizen_app::use_cases::goals::GoalLifetimeEffort;
use kaizen_domain::{
    BlockTemplate, DayBlock, DayInstance, DayMode, FrictionTag, Goal, GoalArea, GoalWeeklyProgress,
    Habit, HabitLog, HabitWeeklyProgress, KaizenReview, ModeBlock, MultiWeekKaizenTrend,
    WeeklyKaizenSummary,
};

fn saturating_u32(val: usize) -> u32 {
    u32::try_from(val).unwrap_or(u32::MAX)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SyncDirectiveKind {
    None,
    RunNow,
    ScheduleTimer,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SyncDirectiveFfi {
    pub kind: SyncDirectiveKind,
    pub delay_ms: Option<i64>,
}

impl From<SyncDirective> for SyncDirectiveFfi {
    fn from(d: SyncDirective) -> Self {
        match d {
            SyncDirective::None => Self {
                kind: SyncDirectiveKind::None,
                delay_ms: None,
            },
            SyncDirective::RunNow => Self {
                kind: SyncDirectiveKind::RunNow,
                delay_ms: None,
            },
            SyncDirective::ScheduleTimer { delay_ms } => Self {
                kind: SyncDirectiveKind::ScheduleTimer,
                delay_ms: Some(delay_ms),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SyncStatusFfi {
    Idle,
    Pending,
    Syncing,
    Synced,
    Offline,
    Error,
}

impl From<SyncStatus> for SyncStatusFfi {
    fn from(s: SyncStatus) -> Self {
        match s {
            SyncStatus::Idle => Self::Idle,
            SyncStatus::Pending => Self::Pending,
            SyncStatus::Syncing => Self::Syncing,
            SyncStatus::Synced => Self::Synced,
            SyncStatus::Offline => Self::Offline,
            SyncStatus::Error => Self::Error,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SyncReportFfi {
    pub pushed: u32,
    pub pulled: u32,
    pub pending_remaining: u32,
    pub last_synced_at: i64,
}

impl From<SyncReport> for SyncReportFfi {
    fn from(r: SyncReport) -> Self {
        Self {
            pushed: saturating_u32(r.pushed),
            pulled: saturating_u32(r.pulled),
            pending_remaining: saturating_u32(r.pending_remaining),
            last_synced_at: r.last_synced_at,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SyncEventKind {
    Dirty,
    SyncStarted,
    SyncSucceeded,
    SyncFailed,
    Offline,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SyncEventFfi {
    pub kind: SyncEventKind,
    pub pending_count: Option<u32>,
    pub report: Option<SyncReportFfi>,
    pub message: Option<String>,
    pub retry_after_ms: Option<i64>,
}

impl From<SyncEvent> for SyncEventFfi {
    fn from(e: SyncEvent) -> Self {
        match e {
            SyncEvent::Dirty { pending_count } => Self {
                kind: SyncEventKind::Dirty,
                pending_count: Some(saturating_u32(pending_count)),
                report: None,
                message: None,
                retry_after_ms: None,
            },
            SyncEvent::SyncStarted => Self {
                kind: SyncEventKind::SyncStarted,
                pending_count: None,
                report: None,
                message: None,
                retry_after_ms: None,
            },
            SyncEvent::SyncSucceeded { report } => Self {
                kind: SyncEventKind::SyncSucceeded,
                pending_count: Some(saturating_u32(report.pending_remaining)),
                report: Some(report.into()),
                message: None,
                retry_after_ms: None,
            },
            SyncEvent::SyncFailed {
                message,
                pending_count,
                retry_after_ms,
            } => Self {
                kind: SyncEventKind::SyncFailed,
                pending_count: Some(saturating_u32(pending_count)),
                report: None,
                message: Some(message),
                retry_after_ms,
            },
            SyncEvent::Offline { pending_count } => Self {
                kind: SyncEventKind::Offline,
                pending_count: Some(saturating_u32(pending_count)),
                report: None,
                message: None,
                retry_after_ms: None,
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SyncCycleFfi {
    pub executed: bool,
    pub status: SyncStatusFfi,
    pub report: Option<SyncReportFfi>,
    pub error: Option<String>,
    pub next_directive: SyncDirectiveFfi,
}

impl SyncCycleFfi {
    pub fn from_result(res: SyncCycleResult, status: SyncStatus) -> Self {
        Self {
            executed: res.executed,
            status: status.into(),
            report: res.report.map(Into::into),
            error: res.error.map(|e| e.to_string()),
            next_directive: res.next_directive.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct MutationOutcomeFfi {
    pub sync_directive: SyncDirectiveFfi,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CreateOutcomeFfi {
    pub id: String,
    pub sync_directive: SyncDirectiveFfi,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AccountStatusFfi {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub pending_count: u32,
    pub last_synced_at: i64,
    pub sync_status: SyncStatusFfi,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SignInResultFfi {
    pub signed_in: bool,
    pub user_id: String,
    pub email: Option<String>,
    pub sync_report: Option<SyncReportFfi>,
    pub sync_error: Option<String>,
}

// --- Entity DTOs ---

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GoalAreaFfi {
    pub id: String,
    pub name: String,
    pub sort_order: i32,
    pub goal_count: u32,
    pub template_count: u32,
}

impl GoalAreaFfi {
    pub fn from_domain(a: &GoalArea, goal_count: usize, template_count: usize) -> Self {
        Self {
            id: a.meta.id.clone(),
            name: a.name.clone(),
            sort_order: a.sort_order,
            goal_count: saturating_u32(goal_count),
            template_count: saturating_u32(template_count),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ModeBlockFfi {
    pub id: String,
    pub mode_id: String,
    pub template_id: Option<String>,
    pub title: String,
    pub category: String,
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
    pub sort_order: i32,
}

impl From<&ModeBlock> for ModeBlockFfi {
    fn from(b: &ModeBlock) -> Self {
        Self {
            id: b.meta.id.clone(),
            mode_id: b.mode_id.clone(),
            template_id: b.template_id.clone(),
            title: b.title.clone(),
            category: b.category.as_str().to_owned(),
            color: b.color.as_str().to_owned(),
            start_minute: b.start_minute,
            end_minute: b.end_minute,
            goal_id: b.goal_id.clone(),
            sort_order: b.sort_order,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayModeFfi {
    pub id: String,
    pub name: String,
    pub shutdown_minute: i32,
    pub weekdays: Vec<u8>,
    pub is_default: bool,
    pub sort_order: i32,
    pub blocks: Vec<ModeBlockFfi>,
}

impl DayModeFfi {
    pub fn from_domain(m: &DayMode, blocks: Vec<ModeBlockFfi>) -> Self {
        Self {
            id: m.meta.id.clone(),
            name: m.name.clone(),
            shutdown_minute: m.shutdown_minute,
            weekdays: m.weekdays.clone(),
            is_default: m.is_default,
            sort_order: m.sort_order,
            blocks,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GoalFfi {
    pub id: String,
    pub title: String,
    pub area_id: String,
    pub area: String,
    pub target_unit: String,
    pub weekly_target: i32,
    pub target_date: Option<String>,
    pub completed_at: Option<i64>,
    pub sort_order: i32,
    pub archived: bool,
}

impl From<&Goal> for GoalFfi {
    fn from(g: &Goal) -> Self {
        Self {
            id: g.meta.id.clone(),
            title: g.title.clone(),
            area_id: g.area_id.clone(),
            area: g.area.clone(),
            target_unit: g.target_unit.as_str().to_owned(),
            weekly_target: g.weekly_target,
            target_date: g.target_date.clone(),
            completed_at: g.completed_at,
            sort_order: g.sort_order,
            archived: g.archived,
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct GoalWithProgressFfi {
    pub goal: GoalFfi,
    pub weekly_earned: i32,
    pub weekly_partial_count: u32,
    pub weekly_ratio: f64,
    pub lifetime_minutes: i32,
    pub lifetime_sessions: u32,
}

impl GoalWithProgressFfi {
    pub fn from_parts(
        g: &Goal,
        progress: Option<&GoalWeeklyProgress>,
        effort: GoalLifetimeEffort,
    ) -> Self {
        Self {
            goal: GoalFfi::from(g),
            weekly_earned: progress.map_or(0, |p| p.earned),
            weekly_partial_count: saturating_u32(progress.map_or(0, |p| p.partial_count)),
            weekly_ratio: progress.map_or(0.0, |p| p.ratio),
            lifetime_minutes: effort.total_minutes,
            lifetime_sessions: saturating_u32(effort.total_sessions),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct BlockTemplateFfi {
    pub id: String,
    pub title: String,
    pub area_id: String,
    pub area_name: String,
    pub is_rest: bool,
    pub goal_id: Option<String>,
    pub color: String,
    pub sort_order: i32,
    pub used_slot_count: u32,
}

impl BlockTemplateFfi {
    pub fn from_domain(t: &BlockTemplate, area_name: String, used_slot_count: usize) -> Self {
        Self {
            id: t.meta.id.clone(),
            title: t.title.clone(),
            area_id: t.area_id.clone(),
            area_name,
            is_rest: t.is_rest,
            goal_id: t.goal_id.clone(),
            color: t.color.as_str().to_owned(),
            sort_order: t.sort_order,
            used_slot_count: saturating_u32(used_slot_count),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayInstanceFfi {
    pub id: String,
    pub date_key: String,
    pub mode_id: Option<String>,
    pub mode_name: String,
    pub shutdown_minute: i32,
    pub shutdown_completed_at: Option<i64>,
    pub reflection_note: String,
}

impl DayInstanceFfi {
    pub fn from_domain(di: &DayInstance, mode_name: String) -> Self {
        Self {
            id: di.meta.id.clone(),
            date_key: di.date_key.clone(),
            mode_id: di.mode_id.clone(),
            mode_name,
            shutdown_minute: di.shutdown_minute,
            shutdown_completed_at: di.shutdown_completed_at,
            reflection_note: di.reflection_note.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayBlockFfi {
    pub id: String,
    pub date_key: String,
    pub source_mode_block_id: Option<String>,
    pub goal_id: Option<String>,
    pub goal_title: Option<String>,
    pub goal_target_date: Option<String>,
    pub title: String,
    pub category: String,
    pub area_name: String,
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub status: String,
    pub actual_minutes: i32,
    pub moved_to_date: Option<String>,
    pub is_overtime: bool,
    pub friction_tag: Option<String>,
    pub friction_note: String,
}

impl DayBlockFfi {
    pub fn from_domain(
        b: &DayBlock,
        area_name: String,
        goal_title: Option<String>,
        goal_target_date: Option<String>,
    ) -> Self {
        Self {
            id: b.meta.id.clone(),
            date_key: b.date_key.clone(),
            source_mode_block_id: b.source_mode_block_id.clone(),
            goal_id: b.goal_id.clone(),
            goal_title,
            goal_target_date,
            title: b.title.clone(),
            category: b.category.as_str().to_owned(),
            area_name,
            color: b.color.as_str().to_owned(),
            start_minute: b.start_minute,
            end_minute: b.end_minute,
            status: b.status.as_str().to_owned(),
            actual_minutes: b.actual_minutes,
            moved_to_date: b.moved_to_date.clone(),
            is_overtime: b.is_overtime,
            friction_tag: b.friction_tag.map(|t| t.as_str().to_owned()),
            friction_note: b.friction_note.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct HabitFfi {
    pub id: String,
    pub title: String,
    pub weekly_target_days: i32,
    pub sort_order: i32,
    pub archived: bool,
}

impl From<&Habit> for HabitFfi {
    fn from(h: &Habit) -> Self {
        Self {
            id: h.meta.id.clone(),
            title: h.title.clone(),
            weekly_target_days: h.weekly_target_days,
            sort_order: h.sort_order,
            archived: h.archived,
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct HabitProgressFfi {
    pub habit_id: String,
    pub title: String,
    pub target_days: i32,
    pub completed_days: i32,
    pub ratio: f64,
    pub done_today: bool,
}

impl HabitProgressFfi {
    pub fn from_parts(h: &Habit, p: Option<&HabitWeeklyProgress>, done_today: bool) -> Self {
        Self {
            habit_id: h.meta.id.clone(),
            title: h.title.clone(),
            target_days: h.weekly_target_days,
            completed_days: p.map_or(0, |x| x.completed_days),
            ratio: p.map_or(0.0, |x| x.ratio),
            done_today,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct HabitLogFfi {
    pub id: String,
    pub habit_id: String,
    pub date_key: String,
    pub completed: bool,
}

impl From<&HabitLog> for HabitLogFfi {
    fn from(l: &HabitLog) -> Self {
        Self {
            id: l.meta.id.clone(),
            habit_id: l.habit_id.clone(),
            date_key: l.date_key.clone(),
            completed: l.completed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct KaizenReviewFfi {
    pub id: String,
    pub week_start_key: String,
    pub keep_note: String,
    pub adjust_note: String,
    pub completed_at: Option<i64>,
}

impl From<&KaizenReview> for KaizenReviewFfi {
    fn from(r: &KaizenReview) -> Self {
        Self {
            id: r.meta.id.clone(),
            week_start_key: r.week_start_key.clone(),
            keep_note: r.keep_note.clone(),
            adjust_note: r.adjust_note.clone(),
            completed_at: r.completed_at,
        }
    }
}

// --- Screen View DTOs ---

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TodayViewFfi {
    pub date_key: String,
    pub tomorrow_key: String,
    pub current_minute: i32,
    pub is_today: bool,
    pub instance: DayInstanceFfi,
    pub blocks: Vec<DayBlockFfi>,
    pub modes: Vec<DayModeFfi>,
    pub active_goals: Vec<GoalFfi>,
    pub habits: Vec<HabitProgressFfi>,
    pub habit_logs: Vec<HabitLogFfi>,
    pub is_shutdown_closed: bool,
    pub is_shutdown_active: bool,
    pub pending_productive_blocks: Vec<DayBlockFfi>,
    pub overtime_weekly_count: u32,
    pub overtime_weekly_minutes: i32,
    pub overall_goal_ratio: f64,
    pub overall_habit_ratio: f64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct GoalsViewFfi {
    pub week_start_key: String,
    pub areas: Vec<GoalAreaFfi>,
    pub active_goals: Vec<GoalWithProgressFfi>,
    pub completed_goals: Vec<GoalWithProgressFfi>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ModesViewFfi {
    pub modes: Vec<DayModeFfi>,
    pub templates: Vec<BlockTemplateFfi>,
    pub areas: Vec<GoalAreaFfi>,
    pub habits: Vec<HabitFfi>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct FrictionCountFfi {
    pub tag: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct WeeklySummaryFfi {
    pub week_start_key: String,
    pub overall_goal_ratio: f64,
    pub overall_habit_ratio: f64,
    pub overtime_blocks: u32,
    pub overtime_minutes: i32,
    pub moved_blocks: u32,
    pub skipped_blocks: u32,
    pub partial_blocks: u32,
    pub friction_stats: Vec<FrictionCountFfi>,
}

impl From<WeeklyKaizenSummary> for WeeklySummaryFfi {
    fn from(s: WeeklyKaizenSummary) -> Self {
        Self {
            week_start_key: s.week_start_key,
            overall_goal_ratio: s.overall_goal_ratio,
            overall_habit_ratio: s.overall_habit_ratio,
            overtime_blocks: saturating_u32(s.overtime_blocks),
            overtime_minutes: s.overtime_minutes,
            moved_blocks: saturating_u32(s.moved_blocks),
            skipped_blocks: saturating_u32(s.skipped_blocks),
            partial_blocks: saturating_u32(s.partial_blocks),
            friction_stats: s
                .friction_stats
                .into_iter()
                .map(|f| FrictionCountFfi {
                    tag: f.tag.as_str().to_owned(),
                    count: saturating_u32(f.count),
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct WeeklyTrendPointFfi {
    pub week_start_key: String,
    pub planned_minutes: i32,
    pub productive_minutes: i32,
    pub completed_blocks: u32,
    pub total_blocks: u32,
    pub block_completion_ratio: f64,
    pub habit_consistency_ratio: f64,
    pub is_active: bool,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct MultiWeekTrendFfi {
    pub window_weeks: u32,
    pub start_week_key: String,
    pub end_week_key: String,
    pub active_weeks: u32,
    pub avg_block_percent: i32,
    pub avg_habit_percent: i32,
    pub total_productive_minutes: i32,
    pub points: Vec<WeeklyTrendPointFfi>,
}

impl From<MultiWeekKaizenTrend> for MultiWeekTrendFfi {
    fn from(t: MultiWeekKaizenTrend) -> Self {
        let total_productive_minutes: i32 = t.points.iter().map(|p| p.productive_minutes).sum();
        Self {
            window_weeks: t.window_weeks,
            start_week_key: t.start_week_key,
            end_week_key: t.end_week_key,
            active_weeks: saturating_u32(t.active_weeks),
            avg_block_percent: t.avg_block_percent,
            avg_habit_percent: t.avg_habit_percent,
            total_productive_minutes,
            points: t
                .points
                .into_iter()
                .map(|p| WeeklyTrendPointFfi {
                    week_start_key: p.week_start_key,
                    planned_minutes: p.planned_minutes,
                    productive_minutes: p.productive_minutes,
                    completed_blocks: saturating_u32(p.completed_blocks),
                    total_blocks: saturating_u32(p.total_blocks),
                    block_completion_ratio: p.block_completion_ratio,
                    habit_consistency_ratio: p.habit_consistency_ratio,
                    is_active: p.is_active,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct KaizenGoalProgressFfi {
    pub goal_id: String,
    pub title: String,
    pub target_unit: String,
    pub target: i32,
    pub earned: i32,
    pub ratio: f64,
}

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct KaizenViewFfi {
    pub week_start_key: String,
    pub summary: WeeklySummaryFfi,
    pub trend: MultiWeekTrendFfi,
    pub review: Option<KaizenReviewFfi>,
    pub goal_progress: Vec<KaizenGoalProgressFfi>,
    pub habit_progress: Vec<HabitProgressFfi>,
}

// --- Request DTOs ---

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct UpdateBlockStatusReq {
    pub block_id: String,
    pub status: String,
    pub actual_minutes: Option<i32>,
    pub friction_tag: Option<String>,
    pub friction_note: String,
    /// Set to true to update the linked goal (clearing it when `goal_id` is None).
    pub update_goal_id: bool,
    pub goal_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RescheduleBlockReq {
    pub block_id: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub friction_tag: Option<String>,
    pub friction_note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct MoveBlockReq {
    pub block_id: String,
    pub target_date_key: String,
    pub friction_tag: Option<String>,
    pub friction_note: String,
    pub target_start: Option<i32>,
    pub target_end: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AddAdHocBlockReq {
    pub date_key: String,
    pub title: String,
    pub category: String,
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
    pub is_overtime: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct GoalReq {
    pub title: String,
    pub area_id: String,
    pub target_unit: String,
    pub weekly_target: i32,
    pub target_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct DayModeReq {
    pub name: String,
    pub shutdown_minute: i32,
    pub weekdays: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct BlockTemplateReq {
    pub title: String,
    pub area_id: String,
    pub is_rest: bool,
    pub goal_id: Option<String>,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct AddModeBlockReq {
    pub mode_id: String,
    pub template_id: Option<String>,
    pub title: String,
    pub category: String,
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct UpdateModeBlockReq {
    pub block_id: String,
    pub title: String,
    pub category: String,
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct HabitReq {
    pub title: String,
    pub weekly_target_days: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SaveReviewReq {
    pub week_start_key: String,
    pub keep_note: String,
    pub adjust_note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TimeRangeInputFfi {
    pub id: String,
    pub title: String,
    pub start_minute: i32,
    pub end_minute: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TimeRangeFfi {
    pub start_minute: i32,
    pub end_minute: i32,
}

pub fn parse_friction_opt(raw: Option<&str>) -> Option<FrictionTag> {
    raw.and_then(FrictionTag::normalize)
}
