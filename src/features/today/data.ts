import {
  addAdHocBlock,
  completeDayShutdown,
  ensureSeeded,
  getOrCreateDaySchedule,
  getWeeklyOverview,
  listDayModes,
  listGoalMilestones,
  listGoals,
  moveBlockToDate,
  rescheduleBlockTime,
  switchDayMode,
  toggleHabitLog,
  updateBlockStatus,
} from '../../db/repo.ts';
import { isBakeStorageError, sqliteGrants, useDb } from '../../db/sqlite.ts';
import { addDays, blockDurationMinutes, formatDateKey, formatMinute, getIsoWeekStart } from '../../domain/dates.ts';
import { getNextMilestone } from '../../domain/schedule.ts';
import { evaluateShutdownState } from '../../domain/shutdown.ts';
import type { BlockCategory, BlockStatus, FrictionTag } from '../../domain/types.ts';
import type { Sources } from '../../../app.contract.d.ts';

export const todayGrants = sqliteGrants;

const CATEGORY_LABELS: Record<BlockCategory, string> = {
  deep_work: 'Deep Work',
  study: 'Study',
  exercise: 'Exercise',
  rest: 'Rest',
  custom: 'Custom',
};

const FRICTION_LABELS: Record<FrictionTag, string> = {
  unexpected_errand: 'Errand / Emergency',
  low_energy: 'Low Energy',
  block_too_long: 'Block Too Long',
  urgent_deadline: 'Urgent Deadline',
  interruption: 'Interruption',
  overestimated: 'Overestimated',
};

const VALID_CATEGORIES = new Set<string>(['deep_work', 'study', 'exercise', 'rest', 'custom']);
const VALID_STATUSES = new Set<string>(['planned', 'done', 'partial', 'moved', 'skipped']);
const VALID_FRICTIONS = new Set<string>([
  'unexpected_errand',
  'low_energy',
  'block_too_long',
  'urgent_deadline',
  'interruption',
  'overestimated',
]);

/** Compute local minute of day [0..1439] and YYYY-MM-DD key from epoch ms + UTC offset. */
export function localClockInfo(
  epochMs: number,
  utcOffsetMinutes: number,
): { dateKey: string; minuteOfDay: number } {
  const safeEpoch = Number.isFinite(epochMs) ? epochMs : 0;
  const safeOffset = Number.isFinite(utcOffsetMinutes) ? utcOffsetMinutes : 0;
  const shifted = new Date(safeEpoch + safeOffset * 60_000);
  return {
    dateKey: formatDateKey(shifted),
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/** Parse "HH:MM" into minutes since midnight [0..1440], or null if invalid. */
export function parseTimeText(raw: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 1440;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function formatBlockStatusLabel(
  status: BlockStatus,
  actualMinutes: number,
  movedToDate: string | null,
): string {
  switch (status) {
    case 'done':
      return 'Done';
    case 'partial':
      return `Partial · ${actualMinutes}m`;
    case 'moved':
      return movedToDate ? `Moved → ${movedToDate}` : 'Moved';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Planned';
  }
}

function formatMinutesCompact(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hrs = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}

function normalizeFrictionTag(raw: string): FrictionTag | null {
  const trimmed = raw.trim();
  return VALID_FRICTIONS.has(trimmed) ? (trimmed as FrictionTag) : null;
}

function normalizeCategory(raw: string): BlockCategory {
  return VALID_CATEGORIES.has(raw) ? (raw as BlockCategory) : 'custom';
}

function emptyTodayView(dateKey: string, currentMinute: number) {
  return {
    dateKey,
    tomorrowKey: addDays(dateKey, 1),
    isCurrentDay: true,
    modeId: '',
    modeName: 'Workday',
    shutdownMinute: 19 * 60,
    shutdownLabel: '19:00',
    currentMinute,
    nowLabel: formatMinute(currentMinute),
    isShutdownActive: false,
    isShutdownClosed: false,
    pendingProductiveCount: 0,
    modes: [],
    goals: [],
    blocks: [],
    habits: [],
    weeklyGoals: [],
    weeklyGoalPercent: 0,
    weeklyHabitPercent: 0,
    overtimeBlocks: 0,
    overtimeMinutes: 0,
  };
}

export const todaySources: Pick<
  Sources,
  | 'loadTodayView'
  | 'setBlockStatus'
  | 'rescheduleBlock'
  | 'moveBlock'
  | 'createAdHocBlock'
  | 'changeDayMode'
  | 'toggleHabit'
  | 'finishShutdown'
> = {
  loadTodayView: async ([dateKey, utcOffsetMinutes, minuteTick], _store, storage) => {
    const epochMs = minuteTick * 60_000;
    const clock = localClockInfo(epochMs, utcOffsetMinutes);
    const activeDate = dateKey || clock.dateKey;

    try {
      return await useDb(storage, async (db) => {
        await ensureSeeded(db, epochMs);
        const [schedule, modes, goals, milestones, weekly] = await Promise.all([
          getOrCreateDaySchedule(db, activeDate, epochMs),
          listDayModes(db),
          listGoals(db),
          listGoalMilestones(db),
          getWeeklyOverview(db, getIsoWeekStart(activeDate)),
        ]);

        const isCurrentDay = activeDate === clock.dateKey;
        const effectiveMinute = isCurrentDay ? clock.minuteOfDay : 0;
        const shutdown = evaluateShutdownState(schedule.instance, schedule.blocks, effectiveMinute);
        const activeMode = modes.find((m) => m.id === schedule.instance.mode_id);
        const goalById = new Map(goals.map((g) => [g.id, g]));
        const habitLogByHabit = new Map(schedule.habitLogs.map((l) => [l.habit_id, l]));
        const weeklyHabitMap = new Map(weekly.habits.map((h) => [h.habit_id, h]));

        return {
          dateKey: activeDate,
          tomorrowKey: addDays(activeDate, 1),
          isCurrentDay,
          modeId: schedule.instance.mode_id ?? '',
          modeName: activeMode?.name ?? 'Custom Day',
          shutdownMinute: shutdown.shutdown_minute,
          shutdownLabel: formatMinute(shutdown.shutdown_minute),
          currentMinute: clock.minuteOfDay,
          nowLabel: formatMinute(clock.minuteOfDay),
          isShutdownActive: isCurrentDay && shutdown.is_shutdown_active,
          isShutdownClosed: shutdown.is_closed,
          pendingProductiveCount: shutdown.pending_productive_blocks.length,
          modes: modes.map((m) => ({
            id: m.id,
            name: m.name,
            shutdownLabel: formatMinute(m.shutdown_minute),
          })),
          goals: goals
            .filter((g) => !g.archived)
            .map((g) => ({
              id: g.id,
              title: g.title,
            })),
          blocks: schedule.blocks.map((b) => {
            const goal = b.goal_id ? goalById.get(b.goal_id) : undefined;
            const nextMs =
              goal && goal.has_milestones ? getNextMilestone(milestones, goal.id) : null;
            const frictionTag = b.friction_tag ?? '';
            return {
              id: b.id,
              title: b.title,
              category: b.category,
              categoryLabel: CATEGORY_LABELS[b.category],
              timeRange: `${formatMinute(b.start_minute)} – ${formatMinute(b.end_minute)}`,
              startText: formatMinute(b.start_minute),
              endText: formatMinute(b.end_minute),
              durationMinutes: blockDurationMinutes(b.start_minute, b.end_minute),
              status: b.status,
              statusLabel: formatBlockStatusLabel(b.status, b.actual_minutes, b.moved_to_date),
              actualMinutes: b.actual_minutes,
              movedToDate: b.moved_to_date ?? '',
              isOvertime: b.is_overtime,
              frictionTag,
              frictionLabel: b.friction_tag ? FRICTION_LABELS[b.friction_tag] : '',
              frictionNote: b.friction_note,
              goalId: b.goal_id ?? '',
              goalTitle: goal?.title ?? '',
              nextMilestone: nextMs?.title ?? '',
              hasTelemetry: b.is_overtime || frictionTag !== '',
            };
          }),
          habits: schedule.habits
            .filter((h) => !h.archived)
            .map((h) => {
              const log = habitLogByHabit.get(h.id);
              const wk = weeklyHabitMap.get(h.id);
              return {
                id: h.id,
                title: h.title,
                completedToday: log?.completed ?? false,
                weeklyCompleted: wk?.completed_days ?? 0,
                weeklyTarget: h.weekly_target_days,
              };
            }),
          weeklyGoals: weekly.goals.map((g) => ({
            goalId: g.goal_id,
            title: g.title,
            area: g.area,
            targetUnit: g.target_unit,
            earnedLabel:
              g.target_unit === 'minutes'
                ? formatMinutesCompact(g.earned)
                : `${g.earned}`,
            targetLabel:
              g.target_unit === 'minutes'
                ? formatMinutesCompact(g.weekly_target)
                : `${g.weekly_target} sess`,
            ratio: g.ratio,
            nextMilestone: g.next_milestone_title ?? '',
          })),
          weeklyGoalPercent: Math.round(weekly.overall_goal_ratio * 100),
          weeklyHabitPercent: Math.round(weekly.overall_habit_ratio * 100),
          overtimeBlocks: weekly.overtime_blocks,
          overtimeMinutes: weekly.overtime_minutes,
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return emptyTodayView(activeDate, clock.minuteOfDay);
      }
      throw err;
    }
  },

  setBlockStatus: async (
    [blockId, rawStatus, actualMinutes, rawFrictionTag, frictionNote, nowMs],
    _store,
    storage,
  ) => {
    if (!VALID_STATUSES.has(rawStatus)) {
      return { ok: false, error: 'Unsupported block status.' };
    }
    const status = rawStatus as BlockStatus;
    if (status === 'partial' && actualMinutes <= 0) {
      return { ok: false, error: 'Enter actual minutes greater than 0 for a partial block.' };
    }

    await useDb(storage, (db) =>
      updateBlockStatus(
        db,
        blockId,
        status,
        status === 'partial' ? Math.round(actualMinutes) : null,
        normalizeFrictionTag(rawFrictionTag),
        frictionNote.trim(),
        nowMs,
      ),
    );
    return { ok: true, error: '' };
  },

  rescheduleBlock: async (
    [blockId, startText, endText, rawFrictionTag, frictionNote, nowMs],
    _store,
    storage,
  ) => {
    const startMinute = parseTimeText(startText);
    const endMinute = parseTimeText(endText);
    if (startMinute === null || endMinute === null) {
      return { ok: false, error: 'Use HH:MM format, for example 14:30.' };
    }
    if (endMinute <= startMinute) {
      return { ok: false, error: 'End time must be after start time.' };
    }

    await useDb(storage, (db) =>
      rescheduleBlockTime(
        db,
        blockId,
        startMinute,
        endMinute,
        normalizeFrictionTag(rawFrictionTag),
        frictionNote.trim(),
        nowMs,
      ),
    );
    return { ok: true, error: '' };
  },

  moveBlock: async (
    [blockId, targetDateKey, rawFrictionTag, frictionNote, nowMs],
    _store,
    storage,
  ) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDateKey.trim())) {
      return { ok: false, error: 'Choose a valid target date (YYYY-MM-DD).' };
    }

    await useDb(storage, (db) =>
      moveBlockToDate(
        db,
        blockId,
        targetDateKey.trim(),
        normalizeFrictionTag(rawFrictionTag),
        frictionNote.trim(),
        nowMs,
      ),
    );
    return { ok: true, error: '' };
  },

  createAdHocBlock: async (
    [dateKey, title, rawCategory, startText, endText, goalId, isOvertime, rawFrictionTag, frictionNote, nowMs],
    _store,
    storage,
  ) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return { ok: false, error: 'Enter a block title.' };
    }
    const startMinute = parseTimeText(startText);
    const endMinute = parseTimeText(endText);
    if (startMinute === null || endMinute === null) {
      return { ok: false, error: 'Use HH:MM format, for example 20:00.' };
    }
    if (endMinute <= startMinute) {
      return { ok: false, error: 'End time must be after start time.' };
    }

    await useDb(storage, (db) =>
      addAdHocBlock(
        db,
        {
          dateKey,
          title: cleanTitle,
          category: normalizeCategory(rawCategory),
          startMinute,
          endMinute,
          goalId: goalId.trim() || null,
          isOvertime,
          frictionTag: normalizeFrictionTag(rawFrictionTag),
          frictionNote: frictionNote.trim(),
        },
        nowMs,
      ),
    );
    return { ok: true, error: '' };
  },

  changeDayMode: async ([dateKey, modeId, nowMs], _store, storage) => {
    await useDb(storage, (db) => switchDayMode(db, dateKey, modeId, nowMs));
    return { ok: true, error: '' };
  },

  toggleHabit: async ([habitId, dateKey, completed, nowMs], _store, storage) => {
    await useDb(storage, (db) => toggleHabitLog(db, habitId, dateKey, completed, nowMs));
    return { ok: true, error: '' };
  },

  finishShutdown: async ([dateKey, nowMs], _store, storage) => {
    await useDb(storage, (db) => completeDayShutdown(db, dateKey, nowMs));
    return { ok: true, error: '' };
  },
};
