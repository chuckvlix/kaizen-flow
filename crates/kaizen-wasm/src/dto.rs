//! Serde camelCase DTOs bridging `kaizen-wasm` and the Preact TypeScript web client.

use kaizen_app::ports::{SyncEvent, SyncReport};
use kaizen_app::sync::{SyncCycleResult, SyncDirective, SyncStatus};
use kaizen_app::use_cases::goals::GoalLifetimeEffort;
use kaizen_domain::{
    BlockTemplate, DayBlock, DayInstance, DayMode, FrictionTag, Goal, GoalArea, GoalWeeklyProgress,
    Habit, HabitLog, HabitWeeklyProgress, KaizenReview, ModeBlock, MultiWeekKaizenTrend,
    WeeklyKaizenSummary,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncDirectiveDto {
    pub kind: String,
    pub delay_ms: Option<i64>,
}

impl From<SyncDirective> for SyncDirectiveDto {
    fn from(d: SyncDirective) -> Self {
        match d {
            SyncDirective::None => Self {
                kind: "none".to_owned(),
                delay_ms: None,
            },
            SyncDirective::RunNow => Self {
                kind: "run_now".to_owned(),
                delay_ms: None,
            },
            SyncDirective::ScheduleTimer { delay_ms } => Self {
                kind: "schedule_timer".to_owned(),
                delay_ms: Some(delay_ms),
            },
        }
    }
}

pub const fn sync_status_str(status: SyncStatus) -> &'static str {
    match status {
        SyncStatus::Idle => "idle",
        SyncStatus::Pending => "pending",
        SyncStatus::Syncing => "syncing",
        SyncStatus::Synced => "synced",
        SyncStatus::Offline => "offline",
        SyncStatus::Error => "error",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncReportDto {
    pub pushed: usize,
    pub pulled: usize,
    pub pending_remaining: usize,
    pub last_synced_at: i64,
}

impl From<SyncReport> for SyncReportDto {
    fn from(r: SyncReport) -> Self {
        Self {
            pushed: r.pushed,
            pulled: r.pulled,
            pending_remaining: r.pending_remaining,
            last_synced_at: r.last_synced_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncEventDto {
    pub kind: String,
    pub pending_count: Option<usize>,
    pub report: Option<SyncReportDto>,
    pub message: Option<String>,
    pub retry_after_ms: Option<i64>,
}

impl From<SyncEvent> for SyncEventDto {
    fn from(e: SyncEvent) -> Self {
        match e {
            SyncEvent::Dirty { pending_count } => Self {
                kind: "dirty".to_owned(),
                pending_count: Some(pending_count),
                report: None,
                message: None,
                retry_after_ms: None,
            },
            SyncEvent::SyncStarted => Self {
                kind: "sync_started".to_owned(),
                pending_count: None,
                report: None,
                message: None,
                retry_after_ms: None,
            },
            SyncEvent::SyncSucceeded { report } => Self {
                kind: "sync_succeeded".to_owned(),
                pending_count: Some(report.pending_remaining),
                report: Some(report.into()),
                message: None,
                retry_after_ms: None,
            },
            SyncEvent::SyncFailed {
                message,
                pending_count,
                retry_after_ms,
            } => Self {
                kind: "sync_failed".to_owned(),
                pending_count: Some(pending_count),
                report: None,
                message: Some(message),
                retry_after_ms,
            },
            SyncEvent::Offline { pending_count } => Self {
                kind: "offline".to_owned(),
                pending_count: Some(pending_count),
                report: None,
                message: None,
                retry_after_ms: None,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncCycleDto {
    pub executed: bool,
    pub status: String,
    pub report: Option<SyncReportDto>,
    pub error: Option<String>,
    pub next_directive: SyncDirectiveDto,
}

impl SyncCycleDto {
    pub fn from_result(res: SyncCycleResult, status: SyncStatus) -> Self {
        Self {
            executed: res.executed,
            status: sync_status_str(status).to_owned(),
            report: res.report.map(Into::into),
            error: res.error.map(|e| e.to_string()),
            next_directive: res.next_directive.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MutationResultDto<T> {
    pub data: T,
    pub sync_directive: SyncDirectiveDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatusDto {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
    pub pending_count: usize,
    pub last_synced_at: i64,
    pub sync_status: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignInResultDto {
    pub signed_in: bool,
    pub user_id: String,
    pub email: Option<String>,
    pub sync_report: Option<SyncReportDto>,
    pub sync_error: Option<String>,
}

// --- Entity DTOs ---

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoalAreaDto {
    pub id: String,
    pub name: String,
    pub sort_order: i32,
    pub goal_count: usize,
    pub template_count: usize,
}

impl GoalAreaDto {
    pub fn from_domain(a: &GoalArea, goal_count: usize, template_count: usize) -> Self {
        Self {
            id: a.meta.id.clone(),
            name: a.name.clone(),
            sort_order: a.sort_order,
            goal_count,
            template_count,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DayModeDto {
    pub id: String,
    pub name: String,
    pub shutdown_minute: i32,
    pub weekdays: Vec<u8>,
    pub is_default: bool,
    pub sort_order: i32,
    pub blocks: Vec<ModeBlockDto>,
}

impl DayModeDto {
    pub fn from_domain(m: &DayMode, blocks: Vec<ModeBlockDto>) -> Self {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoalDto {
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

impl From<&Goal> for GoalDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GoalWithProgressDto {
    #[serde(flatten)]
    pub goal: GoalDto,
    pub weekly_earned: i32,
    pub weekly_partial_count: usize,
    pub weekly_ratio: f64,
    pub lifetime_minutes: i32,
    pub lifetime_sessions: usize,
}

impl GoalWithProgressDto {
    pub fn from_parts(
        g: &Goal,
        progress: Option<&GoalWeeklyProgress>,
        effort: GoalLifetimeEffort,
    ) -> Self {
        Self {
            goal: GoalDto::from(g),
            weekly_earned: progress.map_or(0, |p| p.earned),
            weekly_partial_count: progress.map_or(0, |p| p.partial_count),
            weekly_ratio: progress.map_or(0.0, |p| p.ratio),
            lifetime_minutes: effort.total_minutes,
            lifetime_sessions: effort.total_sessions,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BlockTemplateDto {
    pub id: String,
    pub title: String,
    pub area_id: String,
    pub area_name: String,
    pub is_rest: bool,
    pub goal_id: Option<String>,
    pub color: String,
    pub sort_order: i32,
    pub used_slot_count: usize,
}

impl BlockTemplateDto {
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
            used_slot_count,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModeBlockDto {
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

impl From<&ModeBlock> for ModeBlockDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DayInstanceDto {
    pub id: String,
    pub date_key: String,
    pub mode_id: Option<String>,
    pub mode_name: String,
    pub shutdown_minute: i32,
    pub shutdown_completed_at: Option<i64>,
    pub reflection_note: String,
}

impl DayInstanceDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DayBlockDto {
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

impl DayBlockDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HabitDto {
    pub id: String,
    pub title: String,
    pub weekly_target_days: i32,
    pub sort_order: i32,
    pub archived: bool,
}

impl From<&Habit> for HabitDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HabitProgressDto {
    pub habit_id: String,
    pub title: String,
    pub target_days: i32,
    pub completed_days: i32,
    pub ratio: f64,
    pub done_today: bool,
}

impl HabitProgressDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HabitLogDto {
    pub id: String,
    pub habit_id: String,
    pub date_key: String,
    pub completed: bool,
}

impl From<&HabitLog> for HabitLogDto {
    fn from(l: &HabitLog) -> Self {
        Self {
            id: l.meta.id.clone(),
            habit_id: l.habit_id.clone(),
            date_key: l.date_key.clone(),
            completed: l.completed,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KaizenReviewDto {
    pub id: String,
    pub week_start_key: String,
    pub keep_note: String,
    pub adjust_note: String,
    pub completed_at: Option<i64>,
}

impl From<&KaizenReview> for KaizenReviewDto {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TodayViewDto {
    pub date_key: String,
    pub tomorrow_key: String,
    pub current_minute: i32,
    pub is_today: bool,
    pub instance: DayInstanceDto,
    pub blocks: Vec<DayBlockDto>,
    pub modes: Vec<DayModeDto>,
    pub active_goals: Vec<GoalDto>,
    pub habits: Vec<HabitProgressDto>,
    pub habit_logs: Vec<HabitLogDto>,
    pub is_shutdown_closed: bool,
    pub is_shutdown_active: bool,
    pub pending_productive_blocks: Vec<DayBlockDto>,
    pub overtime_weekly_count: usize,
    pub overtime_weekly_minutes: i32,
    pub overall_goal_ratio: f64,
    pub overall_habit_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GoalsViewDto {
    pub week_start_key: String,
    pub areas: Vec<GoalAreaDto>,
    pub active_goals: Vec<GoalWithProgressDto>,
    pub completed_goals: Vec<GoalWithProgressDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModesViewDto {
    pub modes: Vec<DayModeDto>,
    pub templates: Vec<BlockTemplateDto>,
    pub areas: Vec<GoalAreaDto>,
    pub habits: Vec<HabitDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FrictionStatDto {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeeklySummaryDto {
    pub week_start_key: String,
    pub overall_goal_ratio: f64,
    pub overall_habit_ratio: f64,
    pub overtime_blocks: usize,
    pub overtime_minutes: i32,
    pub moved_blocks: usize,
    pub skipped_blocks: usize,
    pub partial_blocks: usize,
    pub friction_stats: Vec<FrictionStatDto>,
}

impl From<WeeklyKaizenSummary> for WeeklySummaryDto {
    fn from(s: WeeklyKaizenSummary) -> Self {
        Self {
            week_start_key: s.week_start_key,
            overall_goal_ratio: s.overall_goal_ratio,
            overall_habit_ratio: s.overall_habit_ratio,
            overtime_blocks: s.overtime_blocks,
            overtime_minutes: s.overtime_minutes,
            moved_blocks: s.moved_blocks,
            skipped_blocks: s.skipped_blocks,
            partial_blocks: s.partial_blocks,
            friction_stats: s
                .friction_stats
                .into_iter()
                .map(|f| FrictionStatDto {
                    tag: f.tag.as_str().to_owned(),
                    count: f.count,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KaizenWeekPointDto {
    pub week_start_key: String,
    pub planned_minutes: i32,
    pub productive_minutes: i32,
    pub completed_blocks: usize,
    pub total_blocks: usize,
    pub block_completion_ratio: f64,
    pub habit_consistency_ratio: f64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MultiWeekTrendDto {
    pub window_weeks: u32,
    pub start_week_key: String,
    pub end_week_key: String,
    pub active_weeks: usize,
    pub avg_block_percent: i32,
    pub avg_habit_percent: i32,
    pub total_productive_minutes: i32,
    pub points: Vec<KaizenWeekPointDto>,
}

impl From<MultiWeekKaizenTrend> for MultiWeekTrendDto {
    fn from(t: MultiWeekKaizenTrend) -> Self {
        let total_productive_minutes: i32 = t.points.iter().map(|p| p.productive_minutes).sum();
        Self {
            window_weeks: t.window_weeks,
            start_week_key: t.start_week_key,
            end_week_key: t.end_week_key,
            active_weeks: t.active_weeks,
            avg_block_percent: t.avg_block_percent,
            avg_habit_percent: t.avg_habit_percent,
            total_productive_minutes,
            points: t
                .points
                .into_iter()
                .map(|p| KaizenWeekPointDto {
                    week_start_key: p.week_start_key,
                    planned_minutes: p.planned_minutes,
                    productive_minutes: p.productive_minutes,
                    completed_blocks: p.completed_blocks,
                    total_blocks: p.total_blocks,
                    block_completion_ratio: p.block_completion_ratio,
                    habit_consistency_ratio: p.habit_consistency_ratio,
                    is_active: p.is_active,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KaizenGoalProgressDto {
    pub goal_id: String,
    pub title: String,
    pub target_unit: String,
    pub target: i32,
    pub earned: i32,
    pub ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KaizenViewDto {
    pub week_start_key: String,
    pub summary: WeeklySummaryDto,
    pub trend: MultiWeekTrendDto,
    pub review: Option<KaizenReviewDto>,
    pub goal_progress: Vec<KaizenGoalProgressDto>,
    pub habit_progress: Vec<HabitProgressDto>,
}

// --- Request DTOs ---

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInReq {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBlockStatusReq {
    pub block_id: String,
    pub status: String,
    pub actual_minutes: Option<i32>,
    pub friction_tag: Option<String>,
    #[serde(default)]
    pub friction_note: String,
    /// When omitted (`None`), leaves `goal_id` untouched; `Some(None)` clears it; `Some(Some(id))` sets it.
    pub goal_id: Option<Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleBlockReq {
    pub block_id: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub friction_tag: Option<String>,
    #[serde(default)]
    pub friction_note: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveBlockReq {
    pub block_id: String,
    pub target_date_key: String,
    pub friction_tag: Option<String>,
    #[serde(default)]
    pub friction_note: String,
    pub target_start: Option<i32>,
    pub target_end: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddAdHocBlockReq {
    pub date_key: String,
    pub title: String,
    pub category: String,
    #[serde(default)]
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
    #[serde(default)]
    pub is_overtime: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalReq {
    pub title: String,
    pub area_id: String,
    pub target_unit: String,
    pub weekly_target: i32,
    pub target_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DayModeReq {
    pub name: String,
    pub shutdown_minute: i32,
    pub weekdays: Vec<u8>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockTemplateReq {
    pub title: String,
    pub area_id: String,
    #[serde(default)]
    pub is_rest: bool,
    pub goal_id: Option<String>,
    #[serde(default)]
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddModeBlockReq {
    pub mode_id: String,
    pub template_id: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateModeBlockReq {
    pub block_id: String,
    pub title: String,
    pub category: String,
    #[serde(default)]
    pub color: String,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HabitReq {
    pub title: String,
    pub weekly_target_days: i32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReviewReq {
    pub week_start_key: String,
    #[serde(default)]
    pub keep_note: String,
    #[serde(default)]
    pub adjust_note: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragRangeDto {
    pub id: String,
    pub title: String,
    pub start_minute: i32,
    pub end_minute: i32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragCalcReq {
    pub blocks: Vec<DragRangeDto>,
    pub block_id: String,
    pub orig_start: i32,
    pub orig_end: i32,
    pub delta_minutes: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TimeRangeResultDto {
    pub start_minute: i32,
    pub end_minute: i32,
}

pub fn parse_friction_opt(raw: Option<&str>) -> Option<FrictionTag> {
    raw.and_then(FrictionTag::normalize)
}
