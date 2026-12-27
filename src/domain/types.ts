/** Block activity category for monochrome visual differentiation and shutdown rules. */
export type BlockCategory = 'deep_work' | 'study' | 'exercise' | 'rest' | 'custom';

/** Closed muted gray-biased color palette assignable to reusable and ad-hoc time blocks. */
export const BLOCK_COLORS = [
  'default',
  'obsidian',
  'slate',
  'stone',
  'steel',
  'sage',
  'sand',
] as const;

export type BlockColor = (typeof BLOCK_COLORS)[number];

/** Normalize any raw string/unknown value into a valid BlockColor token key. */
export function normalizeBlockColor(raw: unknown): BlockColor {
  const key = String(raw ?? '').trim().toLowerCase();
  return (BLOCK_COLORS as readonly string[]).includes(key) ? (key as BlockColor) : 'default';
}

/** Manual execution lifecycle of a scheduled block on a specific day. */
export type BlockStatus = 'planned' | 'done' | 'partial' | 'moved' | 'skipped';

/** Broad life area for long-term goals (user-configurable name or starter key). */
export type GoalArea = string;

/** Map a user-defined Area name + rest flag to a visual/semantic BlockCategory. */
export function categoryFromAreaAndRest(areaName: string, isRest: boolean): BlockCategory {
  if (isRest) return 'rest';
  const normalized = areaName.trim().toLowerCase();
  if (normalized === 'work' || normalized === 'trabajo') return 'deep_work';
  if (normalized === 'study' || normalized === 'estudio') return 'study';
  if (normalized === 'exercise' || normalized === 'ejercicio') return 'exercise';
  return 'custom';
}

/** Reusable time block template in the global Modes catalog (title, area, rest flag, color, optional legacy goal). */
export interface BlockTemplate extends SyncMetadata {
  title: string;
  area_id: string;
  is_rest: boolean;
  goal_id: string | null;
  color: BlockColor;
  sort_order: number;
}

/** Starter goal area keys and default display labels seeded for new users. */
export const DEFAULT_GOAL_AREA_KEYS = ['work', 'study', 'exercise', 'personal'] as const;
export const DEFAULT_GOAL_AREA_LABELS: Record<(typeof DEFAULT_GOAL_AREA_KEYS)[number], string> = {
  work: 'Work',
  study: 'Study',
  exercise: 'Exercise',
  personal: 'Personal',
};

/** User-defined goal area record synced across devices. */
export interface GoalAreaRecord extends SyncMetadata {
  name: string;
  sort_order: number;
}

/** Weekly measurement unit for a goal. */
export type GoalTargetUnit = 'minutes' | 'sessions';

/** Optional quick Kaizen friction tag explaining why a block deviated or went overtime. */
export type FrictionTag =
  | 'unexpected_errand'
  | 'low_energy'
  | 'block_too_long'
  | 'urgent_deadline'
  | 'interruption'
  | 'overestimated';

/** Local sync state for offline-first SQLite rows. */
export type SyncState = 'pending' | 'synced';

/** Common synchronization metadata shared by all synced entities. */
export interface SyncMetadata {
  id: string;
  user_id: string | null;
  updated_at: number;
  deleted_at: number | null;
  sync_state: SyncState;
}

/** Reusable template describing a type of day (e.g. Workday, Weekend, Light Day). */
export interface DayMode extends SyncMetadata {
  name: string;
  /** Minute of day [0..1439] when guided soft shutdown begins (e.g. 1140 = 19:00). */
  shutdown_minute: number;
  /** Weekday numbers (0=Sun..6=Sat) assigned by default to this mode. */
  weekdays: number[];
  is_default: boolean;
  sort_order: number;
}

/** Template block belonging to a DayMode. */
export interface ModeBlock extends SyncMetadata {
  mode_id: string;
  template_id: string | null;
  title: string;
  category: BlockCategory;
  color: BlockColor;
  /** Start minute from midnight [0..1439]. */
  start_minute: number;
  /** End minute from midnight [1..1440], strictly greater than start_minute. */
  end_minute: number;
  goal_id: string | null;
  sort_order: number;
}

/** SMART long-term goal with a weekly commitment and optional deadline/completion state. */
export interface Goal extends SyncMetadata {
  title: string;
  area_id: string;
  area: GoalArea;
  target_unit: GoalTargetUnit;
  /** Weekly target in minutes (when target_unit='minutes') or sessions (when 'sessions'). */
  weekly_target: number;
  /** Optional deadline in YYYY-MM-DD format. */
  target_date: string | null;
  /** Timestamp (ms) when the goal was marked completed (distinct from archived). */
  completed_at: number | null;
  /** User-chosen priority order (lower comes first). */
  sort_order: number;
  archived: boolean;
}

/** Concrete calendar day instance (YYYY-MM-DD), editable independently of its source DayMode. */
export interface DayInstance extends SyncMetadata {
  date_key: string;
  mode_id: string | null;
  shutdown_minute: number;
  shutdown_completed_at: number | null;
  reflection_note: string;
}

/** Concrete scheduled block for a specific calendar date. */
export interface DayBlock extends SyncMetadata {
  date_key: string;
  source_mode_block_id: string | null;
  goal_id: string | null;
  title: string;
  category: BlockCategory;
  color: BlockColor;
  start_minute: number;
  end_minute: number;
  status: BlockStatus;
  /** Minutes actually completed (equals planned duration when 'done', user-entered when 'partial'). */
  actual_minutes: number;
  moved_to_date: string | null;
  is_overtime: boolean;
  friction_tag: FrictionTag | null;
  friction_note: string;
}

/** Unscheduled lightweight daily habit. */
export interface Habit extends SyncMetadata {
  title: string;
  weekly_target_days: number;
  sort_order: number;
  archived: boolean;
}

/** Daily completion mark for a Habit on a specific date_key. */
export interface HabitLog extends SyncMetadata {
  habit_id: string;
  date_key: string;
  completed: boolean;
}

/** Weekly Kaizen reflection entry keyed by Monday YYYY-MM-DD. */
export interface KaizenReview extends SyncMetadata {
  week_start_key: string;
  keep_note: string;
  adjust_note: string;
  completed_at: number | null;
}

/** Derived weekly attainment summary for a single Goal. */
export interface WeeklyGoalProgress {
  goal_id: string;
  title: string;
  area: GoalArea;
  target_unit: GoalTargetUnit;
  weekly_target: number;
  earned: number;
  partial_count: number;
  ratio: number;
  target_date: string | null;
  completed_at: number | null;
}

/** Cumulative lifetime effort logged against a Goal across all non-deleted day blocks. */
export interface GoalLifetimeEffort {
  total_minutes: number;
  total_sessions: number;
}

/** Weekly data point for multi-week Kaizen evolution charts. */
export interface KaizenTrendWeek {
  week_start_key: string;
  block_completion_ratio: number;
  habit_consistency_ratio: number;
  productive_minutes: number;
  planned_minutes: number;
  completed_blocks: number;
  total_blocks: number;
}

/** Aggregated multi-week Kaizen evolution summary (4, 12, or 24 weeks). */
export interface KaizenTrendSummary {
  window_weeks: 4 | 12 | 24;
  weeks: KaizenTrendWeek[];
  avg_block_percent: number;
  avg_habit_percent: number;
  total_productive_minutes: number;
  active_weeks: number;
}

/** Derived weekly consistency summary for a Habit. */
export interface WeeklyHabitProgress {
  habit_id: string;
  title: string;
  weekly_target_days: number;
  completed_days: number;
  ratio: number;
}

/** Current soft shutdown status for a day instance. */
export interface ShutdownState {
  is_shutdown_active: boolean;
  is_closed: boolean;
  shutdown_minute: number;
  pending_productive_blocks: DayBlock[];
}

/** Count of friction occurrences by reason tag. */
export interface FrictionStat {
  tag: FrictionTag;
  count: number;
}

/** Aggregated weekly Kaizen metrics for reflection and mode adjustment. */
export interface WeeklyKaizenSummary {
  week_start_key: string;
  goals: WeeklyGoalProgress[];
  overall_goal_ratio: number;
  habits: WeeklyHabitProgress[];
  overall_habit_ratio: number;
  overtime_blocks: number;
  overtime_minutes: number;
  moved_blocks: number;
  skipped_blocks: number;
  partial_blocks: number;
  friction_stats: FrictionStat[];
}

/** Generator function for client-side UUIDs. */
export type IdGenerator = () => string;
