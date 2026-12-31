export type SyncStatusKind = 'idle' | 'pending' | 'syncing' | 'synced' | 'offline' | 'error';

export interface SyncDirectiveDto {
  kind: 'none' | 'run_now' | 'schedule_timer';
  delayMs: number | null;
}

export interface SyncReportDto {
  pushed: number;
  pulled: number;
  pendingRemaining: number;
  lastSyncedAt: number;
}

export interface SyncEventDto {
  kind: 'dirty' | 'sync_started' | 'sync_succeeded' | 'sync_failed' | 'offline';
  pendingCount: number | null;
  report: SyncReportDto | null;
  message: string | null;
  retryAfterMs: number | null;
}

export interface SyncCycleDto {
  executed: boolean;
  status: SyncStatusKind;
  report: SyncReportDto | null;
  error: string | null;
  nextDirective: SyncDirectiveDto;
}

export interface MutationResultDto<T> {
  data: T;
  syncDirective: SyncDirectiveDto;
}

export interface AccountStatusDto {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  pendingCount: number;
  lastSyncedAt: number;
  syncStatus: SyncStatusKind;
  lastError: string | null;
}

export interface SignInResultDto {
  signedIn: boolean;
  userId: string;
  email: string | null;
  syncReport: SyncReportDto | null;
  syncError: string | null;
}

export interface GoalAreaDto {
  id: string;
  name: string;
  sortOrder: number;
  goalCount: number;
  templateCount: number;
}

export interface ModeBlockDto {
  id: string;
  modeId: string;
  templateId: string | null;
  title: string;
  category: string;
  color: string;
  startMinute: number;
  endMinute: number;
  goalId: string | null;
  sortOrder: number;
}

export interface DayModeDto {
  id: string;
  name: string;
  shutdownMinute: number;
  weekdays: number[];
  isDefault: boolean;
  sortOrder: number;
  blocks: ModeBlockDto[];
}

export interface GoalDto {
  id: string;
  title: string;
  areaId: string;
  area: string;
  targetUnit: 'minutes' | 'sessions';
  weeklyTarget: number;
  targetDate: string | null;
  completedAt: number | null;
  sortOrder: number;
  archived: boolean;
}

export interface GoalWithProgressDto extends GoalDto {
  weeklyEarned: number;
  weeklyPartialCount: number;
  weeklyRatio: number;
  lifetimeMinutes: number;
  lifetimeSessions: number;
}

export interface BlockTemplateDto {
  id: string;
  title: string;
  areaId: string;
  areaName: string;
  isRest: boolean;
  goalId: string | null;
  color: string;
  sortOrder: number;
  usedSlotCount: number;
}

export interface DayInstanceDto {
  id: string;
  dateKey: string;
  modeId: string | null;
  modeName: string;
  shutdownMinute: number;
  shutdownCompletedAt: number | null;
  reflectionNote: string;
}

export interface DayBlockDto {
  id: string;
  dateKey: string;
  sourceModeBlockId: string | null;
  goalId: string | null;
  goalTitle: string | null;
  goalTargetDate: string | null;
  title: string;
  category: string;
  areaName: string;
  color: string;
  startMinute: number;
  endMinute: number;
  status: 'planned' | 'done' | 'partial' | 'moved' | 'skipped';
  actualMinutes: number;
  movedToDate: string | null;
  isOvertime: boolean;
  frictionTag: string | null;
  frictionNote: string;
}

export interface HabitDto {
  id: string;
  title: string;
  weeklyTargetDays: number;
  sortOrder: number;
  archived: boolean;
}

export interface HabitProgressDto {
  habitId: string;
  title: string;
  targetDays: number;
  completedDays: number;
  ratio: number;
  doneToday: boolean;
}

export interface HabitLogDto {
  id: string;
  habitId: string;
  dateKey: string;
  completed: boolean;
}

export interface KaizenReviewDto {
  id: string;
  weekStartKey: string;
  keepNote: string;
  adjustNote: string;
  completedAt: number | null;
}

export interface TodayViewDto {
  dateKey: string;
  tomorrowKey: string;
  currentMinute: number;
  isToday: boolean;
  instance: DayInstanceDto;
  blocks: DayBlockDto[];
  modes: DayModeDto[];
  activeGoals: GoalDto[];
  habits: HabitProgressDto[];
  habitLogs: HabitLogDto[];
  isShutdownClosed: boolean;
  isShutdownActive: boolean;
  pendingProductiveBlocks: DayBlockDto[];
  overtimeWeeklyCount: number;
  overtimeWeeklyMinutes: number;
  overallGoalRatio: number;
  overallHabitRatio: number;
}

export interface GoalsViewDto {
  weekStartKey: string;
  areas: GoalAreaDto[];
  activeGoals: GoalWithProgressDto[];
  completedGoals: GoalWithProgressDto[];
}

export interface ModesViewDto {
  modes: DayModeDto[];
  templates: BlockTemplateDto[];
  areas: GoalAreaDto[];
  habits: HabitDto[];
}

export interface FrictionStatDto {
  tag: string;
  count: number;
}

export interface WeeklySummaryDto {
  weekStartKey: string;
  overallGoalRatio: number;
  overallHabitRatio: number;
  overtimeBlocks: number;
  overtimeMinutes: number;
  movedBlocks: number;
  skippedBlocks: number;
  partialBlocks: number;
  frictionStats: FrictionStatDto[];
}

export interface KaizenWeekPointDto {
  weekStartKey: string;
  plannedMinutes: number;
  productiveMinutes: number;
  completedBlocks: number;
  totalBlocks: number;
  blockCompletionRatio: number;
  habitConsistencyRatio: number;
  isActive: boolean;
}

export interface MultiWeekTrendDto {
  windowWeeks: number;
  startWeekKey: string;
  endWeekKey: string;
  activeWeeks: number;
  avgBlockPercent: number;
  avgHabitPercent: number;
  totalProductiveMinutes: number;
  points: KaizenWeekPointDto[];
}

export interface KaizenGoalProgressDto {
  goalId: string;
  title: string;
  targetUnit: 'minutes' | 'sessions';
  target: number;
  earned: number;
  ratio: number;
}

export interface KaizenViewDto {
  weekStartKey: string;
  summary: WeeklySummaryDto;
  trend: MultiWeekTrendDto;
  review: KaizenReviewDto | null;
  goalProgress: KaizenGoalProgressDto[];
  habitProgress: HabitProgressDto[];
}

export interface TimeRangeResultDto {
  startMinute: number;
  endMinute: number;
}
