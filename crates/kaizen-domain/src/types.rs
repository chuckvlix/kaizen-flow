//! Canonical v5 entity model, value enums, normalization helpers, and domain errors.

use std::fmt;

/// Category assigned to a scheduled block for analytics and shutdown guards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BlockCategory {
    DeepWork,
    Study,
    Exercise,
    Rest,
    Custom,
}

impl BlockCategory {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DeepWork => "deep_work",
            Self::Study => "study",
            Self::Exercise => "exercise",
            Self::Rest => "rest",
            Self::Custom => "custom",
        }
    }

    pub fn parse_or_custom(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "deep_work" => Self::DeepWork,
            "study" => Self::Study,
            "exercise" => Self::Exercise,
            "rest" => Self::Rest,
            _ => Self::Custom,
        }
    }
}

/// Muted visual color tokens supported on `block_templates`, `mode_blocks`, and `day_blocks`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub enum BlockColor {
    #[default]
    Default,
    Obsidian,
    Slate,
    Stone,
    Steel,
    Sage,
    Sand,
}

impl BlockColor {
    pub const ALL: [Self; 7] = [
        Self::Default,
        Self::Obsidian,
        Self::Slate,
        Self::Stone,
        Self::Steel,
        Self::Sage,
        Self::Sand,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Obsidian => "obsidian",
            Self::Slate => "slate",
            Self::Stone => "stone",
            Self::Steel => "steel",
            Self::Sage => "sage",
            Self::Sand => "sand",
        }
    }

    /// Trims and lowercases `raw`; unknown values normalize to [`BlockColor::Default`].
    pub fn normalize(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "obsidian" => Self::Obsidian,
            "slate" => Self::Slate,
            "stone" => Self::Stone,
            "steel" => Self::Steel,
            "sage" => Self::Sage,
            "sand" => Self::Sand,
            _ => Self::Default,
        }
    }
}

/// Execution lifecycle status of a [`DayBlock`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BlockStatus {
    Planned,
    Done,
    Partial,
    Moved,
    Skipped,
}

impl BlockStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Planned => "planned",
            Self::Done => "done",
            Self::Partial => "partial",
            Self::Moved => "moved",
            Self::Skipped => "skipped",
        }
    }

    pub fn from_str_opt(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "planned" => Some(Self::Planned),
            "done" => Some(Self::Done),
            "partial" => Some(Self::Partial),
            "moved" => Some(Self::Moved),
            "skipped" => Some(Self::Skipped),
            _ => None,
        }
    }

    /// Whether the block occupies its scheduled time slot on the day timeline.
    pub const fn occupies_time(self) -> bool {
        !matches!(self, Self::Moved | Self::Skipped)
    }
}

/// Measurement unit for a SMART goal's weekly target.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum GoalTargetUnit {
    Minutes,
    Sessions,
}

impl GoalTargetUnit {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Minutes => "minutes",
            Self::Sessions => "sessions",
        }
    }

    pub fn parse_or_minutes(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sessions" => Self::Sessions,
            _ => Self::Minutes,
        }
    }
}

/// Optional friction tags recorded when blocks are partial, moved, skipped, or overtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum FrictionTag {
    UnexpectedErrand,
    LowEnergy,
    BlockTooLong,
    UrgentDeadline,
    Interruption,
    Overestimated,
}

impl FrictionTag {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UnexpectedErrand => "unexpected_errand",
            Self::LowEnergy => "low_energy",
            Self::BlockTooLong => "block_too_long",
            Self::UrgentDeadline => "urgent_deadline",
            Self::Interruption => "interruption",
            Self::Overestimated => "overestimated",
        }
    }

    /// Trims and lowercases `raw`; unknown or blank values return `None`.
    pub fn normalize(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "unexpected_errand" => Some(Self::UnexpectedErrand),
            "low_energy" => Some(Self::LowEnergy),
            "block_too_long" => Some(Self::BlockTooLong),
            "urgent_deadline" => Some(Self::UrgentDeadline),
            "interruption" => Some(Self::Interruption),
            "overestimated" => Some(Self::Overestimated),
            _ => None,
        }
    }
}

/// Local-only synchronization state tracked on every synced entity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub enum SyncState {
    #[default]
    Pending,
    Synced,
}

impl SyncState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Synced => "synced",
        }
    }
}

/// Canonical v5 synced tables ordered by foreign-key dependencies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SyncTable {
    GoalAreas,
    DayModes,
    Goals,
    BlockTemplates,
    ModeBlocks,
    DayInstances,
    DayBlocks,
    Habits,
    HabitLogs,
    KaizenReviews,
}

impl SyncTable {
    /// Forward foreign-key order (parents before children).
    pub const ALL: [Self; 10] = [
        Self::GoalAreas,
        Self::DayModes,
        Self::Goals,
        Self::BlockTemplates,
        Self::ModeBlocks,
        Self::DayInstances,
        Self::DayBlocks,
        Self::Habits,
        Self::HabitLogs,
        Self::KaizenReviews,
    ];

    /// Reverse foreign-key order (children before parents).
    pub const ALL_REVERSE: [Self; 10] = [
        Self::KaizenReviews,
        Self::HabitLogs,
        Self::Habits,
        Self::DayBlocks,
        Self::DayInstances,
        Self::ModeBlocks,
        Self::BlockTemplates,
        Self::Goals,
        Self::DayModes,
        Self::GoalAreas,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::GoalAreas => "goal_areas",
            Self::DayModes => "day_modes",
            Self::Goals => "goals",
            Self::BlockTemplates => "block_templates",
            Self::ModeBlocks => "mode_blocks",
            Self::DayInstances => "day_instances",
            Self::DayBlocks => "day_blocks",
            Self::Habits => "habits",
            Self::HabitLogs => "habit_logs",
            Self::KaizenReviews => "kaizen_reviews",
        }
    }

    pub fn cursor_key(self) -> String {
        format!("last_pulled_seq:{}", self.as_str())
    }

    /// PostgREST `on_conflict` target matching Postgres unique constraints.
    pub const fn remote_conflict_target(self) -> &'static str {
        match self {
            Self::DayInstances => "user_id,date_key",
            Self::HabitLogs => "user_id,habit_id,date_key",
            Self::KaizenReviews => "user_id,week_start_key",
            Self::GoalAreas
            | Self::DayModes
            | Self::Goals
            | Self::BlockTemplates
            | Self::ModeBlocks
            | Self::DayBlocks
            | Self::Habits => "id",
        }
    }

    /// Whether the table has a composite natural unique key scoped by user.
    pub const fn has_natural_key(self) -> bool {
        matches!(
            self,
            Self::DayInstances | Self::HabitLogs | Self::KaizenReviews
        )
    }

    /// Parent tables whose rows may be referenced via foreign keys by `self`.
    pub const fn parent_tables(self) -> &'static [Self] {
        match self {
            Self::Goals => &[Self::GoalAreas],
            Self::BlockTemplates => &[Self::GoalAreas, Self::Goals],
            Self::ModeBlocks => &[Self::DayModes, Self::BlockTemplates, Self::Goals],
            Self::DayInstances => &[Self::DayModes],
            Self::DayBlocks => &[Self::Goals],
            Self::HabitLogs => &[Self::Habits],
            Self::GoalAreas | Self::DayModes | Self::Habits | Self::KaizenReviews => &[],
        }
    }
}

/// Default starter goal area names inserted for new users or backfills.
pub const DEFAULT_GOAL_AREA_NAMES: [&str; 4] = ["Work", "Study", "Exercise", "Personal"];

/// Derives a [`BlockCategory`] from a goal area name and rest flag (English and Spanish names).
pub fn category_from_area_and_rest(area_name: &str, is_rest: bool) -> BlockCategory {
    if is_rest {
        return BlockCategory::Rest;
    }
    match area_name.trim().to_ascii_lowercase().as_str() {
        "work" | "trabajo" => BlockCategory::DeepWork,
        "study" | "estudio" => BlockCategory::Study,
        "exercise" | "ejercicio" => BlockCategory::Exercise,
        _ => BlockCategory::Custom,
    }
}

/// Common synchronization metadata present on every v5 synced record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncMetadata {
    pub id: String,
    pub user_id: Option<String>,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub sync_state: SyncState,
}

impl SyncMetadata {
    pub fn new_pending(id: String, user_id: Option<String>, now_ms: i64) -> Self {
        Self {
            id,
            user_id,
            updated_at: now_ms,
            deleted_at: None,
            sync_state: SyncState::Pending,
        }
    }

    pub const fn is_active(&self) -> bool {
        self.deleted_at.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoalArea {
    pub meta: SyncMetadata,
    pub name: String,
    pub sort_order: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayMode {
    pub meta: SyncMetadata,
    pub name: String,
    pub shutdown_minute: i32,
    pub weekdays: Vec<u8>,
    pub is_default: bool,
    pub sort_order: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Goal {
    pub meta: SyncMetadata,
    pub title: String,
    pub area_id: String,
    pub area: String,
    pub target_unit: GoalTargetUnit,
    pub weekly_target: i32,
    pub target_date: Option<String>,
    pub completed_at: Option<i64>,
    pub sort_order: i32,
    pub archived: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockTemplate {
    pub meta: SyncMetadata,
    pub title: String,
    pub area_id: String,
    pub is_rest: bool,
    pub goal_id: Option<String>,
    pub color: BlockColor,
    pub sort_order: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModeBlock {
    pub meta: SyncMetadata,
    pub mode_id: String,
    pub template_id: Option<String>,
    pub title: String,
    pub category: BlockCategory,
    pub color: BlockColor,
    pub start_minute: i32,
    pub end_minute: i32,
    pub goal_id: Option<String>,
    pub sort_order: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayInstance {
    pub meta: SyncMetadata,
    pub date_key: String,
    pub mode_id: Option<String>,
    pub shutdown_minute: i32,
    pub shutdown_completed_at: Option<i64>,
    pub reflection_note: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayBlock {
    pub meta: SyncMetadata,
    pub date_key: String,
    pub source_mode_block_id: Option<String>,
    pub goal_id: Option<String>,
    pub title: String,
    pub category: BlockCategory,
    pub color: BlockColor,
    pub start_minute: i32,
    pub end_minute: i32,
    pub status: BlockStatus,
    pub actual_minutes: i32,
    pub moved_to_date: Option<String>,
    pub is_overtime: bool,
    pub friction_tag: Option<FrictionTag>,
    pub friction_note: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Habit {
    pub meta: SyncMetadata,
    pub title: String,
    pub weekly_target_days: i32,
    pub sort_order: i32,
    pub archived: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HabitLog {
    pub meta: SyncMetadata,
    pub habit_id: String,
    pub date_key: String,
    pub completed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KaizenReview {
    pub meta: SyncMetadata,
    pub week_start_key: String,
    pub keep_note: String,
    pub adjust_note: String,
    pub completed_at: Option<i64>,
}

/// Typed validation and invariant errors emitted by the domain and use cases.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DomainError {
    InvalidDateKey(String),
    InvalidTimeText(String),
    InvalidTimeRange {
        start: i32,
        end: i32,
    },
    InvalidShutdownMinute(i32),
    EmptyField(&'static str),
    InvalidWeeklyTarget {
        unit: GoalTargetUnit,
        value: i32,
    },
    InvalidActualMinutes(i32),
    AreaInUse {
        goal_count: usize,
        template_count: usize,
    },
    TemplateInUse {
        block_count: usize,
    },
    DuplicateArea(String),
    BlockOverlap {
        conflict_title: String,
        conflict_start_minute: i32,
        conflict_end_minute: i32,
    },
    LastMode,
    InvalidMove(String),
    NotFound {
        entity: &'static str,
        id: String,
    },
}

impl fmt::Display for DomainError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDateKey(raw) => write!(f, "invalid date key: {raw}"),
            Self::InvalidTimeText(raw) => write!(f, "invalid time text: {raw}"),
            Self::InvalidTimeRange { start, end } => {
                write!(f, "invalid time range: {start}..{end}")
            }
            Self::InvalidShutdownMinute(min) => write!(f, "invalid shutdown minute: {min}"),
            Self::EmptyField(field) => write!(f, "field must not be empty: {field}"),
            Self::InvalidWeeklyTarget { unit, value } => {
                write!(f, "invalid weekly target {value} for {}", unit.as_str())
            }
            Self::InvalidActualMinutes(min) => write!(f, "invalid actual minutes: {min}"),
            Self::AreaInUse {
                goal_count,
                template_count,
            } => write!(
                f,
                "goal area is in use by {goal_count} goals and {template_count} templates"
            ),
            Self::TemplateInUse { block_count } => {
                write!(f, "block template is in use by {block_count} mode blocks")
            }
            Self::DuplicateArea(name) => write!(f, "duplicate goal area: {name}"),
            Self::BlockOverlap {
                conflict_title,
                conflict_start_minute,
                conflict_end_minute,
            } => write!(
                f,
                "block overlaps with '{conflict_title}' ({conflict_start_minute}..{conflict_end_minute})"
            ),
            Self::LastMode => write!(f, "cannot delete the last remaining day mode"),
            Self::InvalidMove(reason) => write!(f, "invalid block move: {reason}"),
            Self::NotFound { entity, id } => write!(f, "{entity} not found: {id}"),
        }
    }
}

impl std::error::Error for DomainError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_colors_categories_and_friction_tags() {
        assert_eq!(BlockColor::normalize("  SLATE "), BlockColor::Slate);
        assert_eq!(BlockColor::normalize("unknown"), BlockColor::Default);
        assert_eq!(BlockColor::ALL.len(), 7);

        assert_eq!(
            category_from_area_and_rest("Trabajo", false),
            BlockCategory::DeepWork
        );
        assert_eq!(
            category_from_area_and_rest("Study", false),
            BlockCategory::Study
        );
        assert_eq!(
            category_from_area_and_rest("Ejercicio", false),
            BlockCategory::Exercise
        );
        assert_eq!(
            category_from_area_and_rest("Work", true),
            BlockCategory::Rest
        );
        assert_eq!(
            category_from_area_and_rest("Hobbies", false),
            BlockCategory::Custom
        );

        assert_eq!(
            FrictionTag::normalize(" low_energy "),
            Some(FrictionTag::LowEnergy)
        );
        assert_eq!(FrictionTag::normalize(""), None);
        assert_eq!(FrictionTag::normalize("other"), None);
    }

    #[test]
    fn sync_table_order_and_conflict_targets_match_v5() {
        assert_eq!(SyncTable::ALL.len(), 10);
        assert_eq!(SyncTable::ALL_REVERSE.len(), 10);
        assert_eq!(SyncTable::ALL[0], SyncTable::GoalAreas);
        assert_eq!(SyncTable::ALL[9], SyncTable::KaizenReviews);
        assert_eq!(SyncTable::ALL_REVERSE[0], SyncTable::KaizenReviews);
        assert_eq!(SyncTable::ALL_REVERSE[9], SyncTable::GoalAreas);

        assert_eq!(
            SyncTable::DayInstances.remote_conflict_target(),
            "user_id,date_key"
        );
        assert_eq!(
            SyncTable::HabitLogs.remote_conflict_target(),
            "user_id,habit_id,date_key"
        );
        assert_eq!(
            SyncTable::KaizenReviews.remote_conflict_target(),
            "user_id,week_start_key"
        );
        assert_eq!(SyncTable::Goals.remote_conflict_target(), "id");
        assert_eq!(SyncTable::Goals.cursor_key(), "last_pulled_seq:goals");
    }
}
