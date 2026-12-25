/** Block activity category for monochrome visual differentiation and shutdown rules. */
export type BlockCategory = 'deep_work' | 'study' | 'exercise' | 'rest' | 'custom';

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

/** Reusable activity template in the global Modes catalog (title, area, rest flag, optional goal). */
export interface BlockTemplate extends SyncMetadata {
  title: string;
  area_id: string;
  is_rest: boolean;
  goal_id: string | null;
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
  /** Start minute from midnight [0..1439]. */
  start_minute: number;
  /** End minute from midnight [1..1440], strictly greater than start_minute. */
  end_minute: number;
  goal_id: string | null;
  sort_order: number;
}

/** Long-term goal measured weekly in minutes or sessions, with optional milestones. */
export interface Goal extends SyncMetadata {
  title: string;
  area_id: string;
  area: GoalArea;
  target_unit: GoalTargetUnit;
  /** Weekly target in minutes (when target_unit='minutes') or sessions (when 'sessions'). */
  weekly_target: number;
  has_milestones: boolean;
  archived: boolean;
}

/** Optional ordered step under a Goal. */
export interface GoalMilestone extends SyncMetadata {
  goal_id: string;
  title: string;
  sort_order: number;
  completed_at: number | null;
  /** Optional tentative due date in YYYY-MM-DD format. */
  due_date: string | null;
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
  next_milestone_title: string | null;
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
