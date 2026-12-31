import initWasm, { KaizenWebClient } from '../../../../crates/kaizen-wasm/pkg/kaizen_wasm.js';
import type {
  AccountStatusDto,
  GoalsViewDto,
  KaizenViewDto,
  ModesViewDto,
  MutationResultDto,
  SignInResultDto,
  SyncCycleDto,
  SyncDirectiveDto,
  SyncEventDto,
  SyncStatusKind,
  TimeRangeResultDto,
  TodayViewDto,
} from './types';

export class MissingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingConfigError';
  }
}

export interface SyncLiveState {
  status: SyncStatusKind;
  pendingCount: number;
  lastSyncedAt: number;
  lastError: string | null;
}

export function resolveSupabaseEnv(): { url: string; key: string } {
  const url = (import.meta.env.VITE_SUPABASE_URL ?? import.meta.env.SUPABASE_URL ?? '').trim();
  const key = (import.meta.env.VITE_SUPABASE_KEY ?? import.meta.env.SUPABASE_KEY ?? '').trim();
  if (!url || !key) {
    throw new MissingConfigError(
      'Missing SUPABASE_URL or SUPABASE_KEY environment variables. Configure them in .env.local before building or starting the web app.',
    );
  }
  return { url, key };
}

export interface WebClientOptions {
  onSyncState: (state: SyncLiveState) => void;
  onDataSynced: () => void;
}

/** High-level TypeScript wrapper around `KaizenWebClient` adding automatic timer/foreground/online sync. */
export class KaizenClient {
  private timerId: number | null = null;
  private disposed = false;
  private liveState: SyncLiveState = {
    status: 'idle',
    pendingCount: 0,
    lastSyncedAt: 0,
    lastError: null,
  };
  private signedIn = false;

  private readonly handleVisibility = () => {
    if (document.visibilityState === 'visible' && this.signedIn) {
      this.handleDirective(this.raw.on_foreground() as SyncDirectiveDto);
    }
  };
  private readonly handleFocus = () => {
    if (this.signedIn) {
      this.handleDirective(this.raw.on_foreground() as SyncDirectiveDto);
    }
  };
  private readonly handleOnline = () => {
    if (this.signedIn) {
      this.handleDirective(this.raw.on_connectivity_restored() as SyncDirectiveDto);
    }
  };

  private constructor(
    private readonly raw: KaizenWebClient,
    private readonly opts: WebClientOptions,
  ) {
    window.addEventListener('focus', this.handleFocus);
    window.addEventListener('online', this.handleOnline);
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  static async init(opts: WebClientOptions): Promise<KaizenClient> {
    const { url, key } = resolveSupabaseEnv();
    await initWasm();
    let holder: KaizenClient | null = null;
    const raw = await KaizenWebClient.create(url, key, (event: SyncEventDto) => {
      holder?.applySyncEvent(event);
    });
    holder = new KaizenClient(raw, opts);
    return holder;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    window.removeEventListener('focus', this.handleFocus);
    window.removeEventListener('online', this.handleOnline);
    document.removeEventListener('visibilitychange', this.handleVisibility);
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private emitState(patch: Partial<SyncLiveState>): void {
    this.liveState = { ...this.liveState, ...patch };
    this.opts.onSyncState(this.liveState);
  }

  private applySyncEvent(event: SyncEventDto): void {
    switch (event.kind) {
      case 'dirty':
        this.emitState({
          status: 'pending',
          pendingCount: event.pendingCount ?? this.liveState.pendingCount,
        });
        break;
      case 'sync_started':
        this.emitState({ status: 'syncing' });
        break;
      case 'sync_succeeded':
        this.emitState({
          status: (event.pendingCount ?? 0) > 0 ? 'pending' : 'synced',
          pendingCount: event.pendingCount ?? 0,
          lastSyncedAt: event.report?.lastSyncedAt ?? this.liveState.lastSyncedAt,
          lastError: null,
        });
        break;
      case 'offline':
        this.emitState({
          status: 'offline',
          pendingCount: event.pendingCount ?? this.liveState.pendingCount,
          lastError: null,
        });
        break;
      case 'sync_failed':
        this.emitState({
          status: 'error',
          pendingCount: event.pendingCount ?? this.liveState.pendingCount,
          lastError: event.message ?? 'Sync failed',
        });
        break;
    }
  }

  private handleDirective(directive: SyncDirectiveDto): void {
    if (this.disposed || !this.signedIn) return;
    if (directive.kind === 'run_now') {
      this.clearTimer();
      void this.runDueSync();
    } else if (directive.kind === 'schedule_timer') {
      this.clearTimer();
      const delay = Math.max(0, directive.delayMs ?? 1500);
      this.timerId = window.setTimeout(() => {
        this.timerId = null;
        if (this.disposed || !this.signedIn) return;
        const next = this.raw.on_timer_fired() as SyncDirectiveDto;
        if (next.kind === 'run_now') {
          void this.runDueSync();
        } else if (next.kind === 'schedule_timer') {
          this.handleDirective(next);
        }
      }, delay);
    }
  }

  async runDueSync(): Promise<SyncCycleDto | null> {
    if (this.disposed || !this.signedIn) return null;
    try {
      const cycle = (await this.raw.run_due_sync()) as SyncCycleDto;
      this.emitState({
        status: cycle.status,
        pendingCount: cycle.report?.pendingRemaining ?? this.liveState.pendingCount,
        lastSyncedAt: cycle.report?.lastSyncedAt ?? this.liveState.lastSyncedAt,
        lastError: cycle.error,
      });
      if (cycle.executed && !cycle.error && (cycle.report?.pulled ?? 0) > 0) {
        this.opts.onDataSynced();
      }
      this.handleDirective(cycle.nextDirective);
      return cycle;
    } catch (err) {
      this.emitState({
        status: 'error',
        lastError: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  // --- Account ---

  async getAccountStatus(): Promise<AccountStatusDto> {
    const status = (await this.raw.get_account_status()) as AccountStatusDto;
    this.signedIn = status.signedIn;
    this.emitState({
      status: status.syncStatus,
      pendingCount: status.pendingCount,
      lastSyncedAt: status.lastSyncedAt,
      lastError: status.lastError,
    });
    return status;
  }

  async signIn(email: string, password: string): Promise<SignInResultDto> {
    const res = (await this.raw.sign_in(JSON.stringify({ email, password }))) as SignInResultDto;
    this.signedIn = res.signedIn;
    this.emitState({
      status: res.syncError ? 'error' : 'synced',
      pendingCount: res.syncReport?.pendingRemaining ?? this.liveState.pendingCount,
      lastSyncedAt: res.syncReport?.lastSyncedAt ?? this.liveState.lastSyncedAt,
      lastError: res.syncError,
    });
    return res;
  }

  async signOut(): Promise<void> {
    this.clearTimer();
    this.signedIn = false;
    await this.raw.sign_out();
    this.emitState({ status: 'idle', pendingCount: 0, lastSyncedAt: 0, lastError: null });
  }

  async syncNow(): Promise<SyncCycleDto> {
    const cycle = (await this.raw.sync_now()) as SyncCycleDto;
    this.emitState({
      status: cycle.status,
      pendingCount: cycle.report?.pendingRemaining ?? this.liveState.pendingCount,
      lastSyncedAt: cycle.report?.lastSyncedAt ?? this.liveState.lastSyncedAt,
      lastError: cycle.error,
    });
    if (cycle.executed && !cycle.error) {
      this.opts.onDataSynced();
    }
    this.handleDirective(cycle.nextDirective);
    return cycle;
  }

  // --- Queries ---

  getTodayView(dateKey: string, utcOffsetMinutes: number): Promise<TodayViewDto> {
    return this.raw.get_today_view(dateKey, utcOffsetMinutes) as Promise<TodayViewDto>;
  }

  getGoalsView(dateKey: string): Promise<GoalsViewDto> {
    return this.raw.get_goals_view(dateKey) as Promise<GoalsViewDto>;
  }

  getModesView(): Promise<ModesViewDto> {
    return this.raw.get_modes_view() as Promise<ModesViewDto>;
  }

  getKaizenView(anchorDateKey: string, windowWeeks: number): Promise<KaizenViewDto> {
    return this.raw.get_kaizen_view(anchorDateKey, windowWeeks) as Promise<KaizenViewDto>;
  }

  // --- Mutations (every mutation routes its SyncDirective into the auto-sync scheduler) ---

  private async mutate<T>(promise: Promise<unknown>): Promise<T> {
    const res = (await promise) as MutationResultDto<T>;
    this.handleDirective(res.syncDirective);
    return res.data;
  }

  switchDayMode(dateKey: string, modeId: string): Promise<void> {
    return this.mutate(this.raw.switch_day_mode(dateKey, modeId));
  }

  updateBlockStatus(req: {
    blockId: string;
    status: string;
    actualMinutes?: number | null;
    frictionTag?: string | null;
    frictionNote?: string;
    goalId?: string | null;
  }): Promise<void> {
    return this.mutate(this.raw.update_block_status(JSON.stringify(req)));
  }

  rescheduleBlockTime(req: {
    blockId: string;
    startMinute: number;
    endMinute: number;
    frictionTag?: string | null;
    frictionNote?: string;
  }): Promise<void> {
    return this.mutate(this.raw.reschedule_block_time(JSON.stringify(req)));
  }

  moveBlockToDate(req: {
    blockId: string;
    targetDateKey: string;
    frictionTag?: string | null;
    frictionNote?: string;
    targetStart?: number | null;
    targetEnd?: number | null;
  }): Promise<void> {
    return this.mutate(this.raw.move_block_to_date(JSON.stringify(req)));
  }

  addAdHocBlock(req: {
    dateKey: string;
    title: string;
    category: string;
    color: string;
    startMinute: number;
    endMinute: number;
    goalId?: string | null;
    isOvertime?: boolean;
  }): Promise<string> {
    return this.mutate(this.raw.add_ad_hoc_block(JSON.stringify(req)));
  }

  completeDayShutdown(dateKey: string): Promise<void> {
    return this.mutate(this.raw.complete_day_shutdown(dateKey));
  }

  toggleHabitLog(habitId: string, dateKey: string, completed: boolean): Promise<void> {
    return this.mutate(this.raw.toggle_habit_log(habitId, dateKey, completed));
  }

  createGoalArea(name: string): Promise<string> {
    return this.mutate(this.raw.create_goal_area(name));
  }

  updateGoalArea(areaId: string, name: string): Promise<void> {
    return this.mutate(this.raw.update_goal_area(areaId, name));
  }

  deleteGoalArea(areaId: string): Promise<void> {
    return this.mutate(this.raw.delete_goal_area(areaId));
  }

  createGoal(req: {
    title: string;
    areaId: string;
    targetUnit: 'minutes' | 'sessions';
    weeklyTarget: number;
    targetDate?: string | null;
  }): Promise<string> {
    return this.mutate(this.raw.create_goal(JSON.stringify(req)));
  }

  updateGoal(
    goalId: string,
    req: {
      title: string;
      areaId: string;
      targetUnit: 'minutes' | 'sessions';
      weeklyTarget: number;
      targetDate?: string | null;
    },
  ): Promise<void> {
    return this.mutate(this.raw.update_goal(goalId, JSON.stringify(req)));
  }

  setGoalCompleted(goalId: string, completed: boolean): Promise<void> {
    return this.mutate(this.raw.set_goal_completed(goalId, completed));
  }

  archiveGoal(goalId: string): Promise<void> {
    return this.mutate(this.raw.archive_goal(goalId));
  }

  deleteGoal(goalId: string): Promise<void> {
    return this.mutate(this.raw.delete_goal(goalId));
  }

  reorderGoals(sourceGoalId: string, targetGoalId: string): Promise<void> {
    return this.mutate(this.raw.reorder_goals(sourceGoalId, targetGoalId));
  }

  createDayMode(req: { name: string; shutdownMinute: number; weekdays: number[] }): Promise<string> {
    return this.mutate(this.raw.create_day_mode(JSON.stringify(req)));
  }

  updateDayMode(
    modeId: string,
    req: { name: string; shutdownMinute: number; weekdays: number[] },
  ): Promise<void> {
    return this.mutate(this.raw.update_day_mode(modeId, JSON.stringify(req)));
  }

  deleteDayMode(modeId: string): Promise<void> {
    return this.mutate(this.raw.delete_day_mode(modeId));
  }

  createBlockTemplate(req: {
    title: string;
    areaId: string;
    isRest: boolean;
    goalId?: string | null;
    color: string;
  }): Promise<string> {
    return this.mutate(this.raw.create_block_template(JSON.stringify(req)));
  }

  updateBlockTemplate(
    templateId: string,
    req: {
      title: string;
      areaId: string;
      isRest: boolean;
      goalId?: string | null;
      color: string;
    },
  ): Promise<void> {
    return this.mutate(this.raw.update_block_template(templateId, JSON.stringify(req)));
  }

  deleteBlockTemplate(templateId: string): Promise<void> {
    return this.mutate(this.raw.delete_block_template(templateId));
  }

  addModeBlock(req: {
    modeId: string;
    templateId?: string | null;
    title?: string;
    category?: string;
    color?: string;
    startMinute: number;
    endMinute: number;
    goalId?: string | null;
  }): Promise<string> {
    return this.mutate(this.raw.add_mode_block(JSON.stringify(req)));
  }

  updateModeBlockTime(blockId: string, startMinute: number, endMinute: number): Promise<void> {
    return this.mutate(this.raw.update_mode_block_time(blockId, startMinute, endMinute));
  }

  updateModeBlock(req: {
    blockId: string;
    title: string;
    category: string;
    color: string;
    startMinute: number;
    endMinute: number;
    goalId?: string | null;
  }): Promise<void> {
    return this.mutate(this.raw.update_mode_block(JSON.stringify(req)));
  }

  deleteModeBlock(blockId: string): Promise<void> {
    return this.mutate(this.raw.delete_mode_block(blockId));
  }

  createHabit(req: { title: string; weeklyTargetDays: number }): Promise<string> {
    return this.mutate(this.raw.create_habit(JSON.stringify(req)));
  }

  updateHabit(habitId: string, req: { title: string; weeklyTargetDays: number }): Promise<void> {
    return this.mutate(this.raw.update_habit(habitId, JSON.stringify(req)));
  }

  archiveHabit(habitId: string): Promise<void> {
    return this.mutate(this.raw.archive_habit(habitId));
  }

  reorderHabits(sourceHabitId: string, targetHabitId: string): Promise<void> {
    return this.mutate(this.raw.reorder_habits(sourceHabitId, targetHabitId));
  }

  saveKaizenReview(req: {
    weekStartKey: string;
    keepNote: string;
    adjustNote: string;
  }): Promise<void> {
    return this.mutate(this.raw.save_kaizen_review(JSON.stringify(req)));
  }

  computeDragMove(req: {
    blocks: Array<{ id: string; title: string; startMinute: number; endMinute: number }>;
    blockId: string;
    origStart: number;
    origEnd: number;
    deltaMinutes: number;
  }): TimeRangeResultDto {
    return this.raw.compute_drag_move(JSON.stringify(req)) as TimeRangeResultDto;
  }
}
