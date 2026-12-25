import {
  BlockOverlapError,
  addAdHocBlock,
  completeDayShutdown,
  getOrCreateDaySchedule,
  getWeeklyOverview,
  listAllModeBlocks,
  listBlockTemplates,
  listDayModes,
  listGoalAreas,
  listGoalMilestones,
  listGoals,
  moveBlockToDate,
  rescheduleBlockTime,
  switchDayMode,
  toggleHabitLog,
  updateBlockStatus,
} from '../../db/repo.ts';
import { isBakeStorageError, sqliteGrants, useDb } from '../../db/sqlite.ts';
import { addDays, blockDurationMinutes, formatMinute, getIsoWeekStart, parseDateKey } from '../../domain/dates.ts';
import { getNextMilestone } from '../../domain/schedule.ts';
import { evaluateShutdownState } from '../../domain/shutdown.ts';
import type { BlockStatus } from '../../domain/types.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import type { Sources } from '../../../app.contract.d.ts';
import {
  VALID_STATUSES,
  categoryLabel,
  formatBlockStatusLabel,
  formatGoalTargetLabel,
  formatMinutesCompact,
  formatOverlapMessage,
  frictionLabel,
  isSpanishLocale,
  localClockInfo,
  normalizeCategory,
  normalizeFrictionTag,
  parseTimeText,
} from '../shared/format.ts';

export const todayGrants = sqliteGrants;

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
    defaultEndLabel: formatMinute(Math.min(1440, 540 + 60)),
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
  loadTodayView: async ([dateKey, utcOffsetMinutes, minuteTick, locale], store, storage) => {
    const epochMs = minuteTick * 60_000;
    const clock = localClockInfo(epochMs, utcOffsetMinutes);
    const activeDate = dateKey || clock.dateKey;
    const es = isSpanishLocale(locale);
    const session = getStoredSession(store);
    if (!session) {
      return emptyTodayView(activeDate, clock.minuteOfDay);
    }

    try {
      return await useDb(storage, async (db) => {
        const schedule = await getOrCreateDaySchedule(
          db,
          activeDate,
          epochMs,
          undefined,
          session.user.id,
        );
        const [modes, goals, milestones, areas, modeBlocks, templates, weekly] = await Promise.all([
          listDayModes(db),
          listGoals(db),
          listGoalMilestones(db),
          listGoalAreas(db),
          listAllModeBlocks(db),
          listBlockTemplates(db),
          getWeeklyOverview(db, getIsoWeekStart(activeDate)),
        ]);

        const isCurrentDay = activeDate === clock.dateKey;
        const effectiveMinute = isCurrentDay ? clock.minuteOfDay : 0;
        const shutdown = evaluateShutdownState(schedule.instance, schedule.blocks, effectiveMinute);
        const activeMode = modes.find((m) => m.id === schedule.instance.mode_id);
        const goalById = new Map(goals.map((g) => [g.id, g]));
        const areaById = new Map(areas.map((a) => [a.id, a]));
        const areaByLowerName = new Map(areas.map((a) => [a.name.trim().toLowerCase(), a]));
        const modeBlockById = new Map(modeBlocks.map((mb) => [mb.id, mb]));
        const tplById = new Map(templates.map((tpl) => [tpl.id, tpl]));
        const habitLogByHabit = new Map(schedule.habitLogs.map((l) => [l.habit_id, l]));
        const weeklyHabitMap = new Map(weekly.habits.map((h) => [h.habit_id, h]));

        const resolveBlockArea = (b: (typeof schedule.blocks)[number]): { areaId: string; areaLabel: string } => {
          if (b.category === 'rest') {
            return { areaId: '', areaLabel: categoryLabel('rest', locale) };
          }
          const srcMb = b.source_mode_block_id ? modeBlockById.get(b.source_mode_block_id) : undefined;
          const srcTpl = srcMb?.template_id ? tplById.get(srcMb.template_id) : undefined;
          if (srcTpl) {
            const area = areaById.get(srcTpl.area_id);
            if (area) return { areaId: area.id, areaLabel: area.name };
          }
          const fallbackName =
            b.category === 'deep_work'
              ? 'work'
              : b.category === 'study'
                ? 'study'
                : b.category === 'exercise'
                  ? 'exercise'
                  : '';
          const fallbackArea = fallbackName ? areaByLowerName.get(fallbackName) : undefined;
          if (fallbackArea) {
            return { areaId: fallbackArea.id, areaLabel: fallbackArea.name };
          }
          return { areaId: '', areaLabel: categoryLabel(b.category, locale) };
        };

        return {
          dateKey: activeDate,
          tomorrowKey: addDays(activeDate, 1),
          isCurrentDay,
          modeId: schedule.instance.mode_id ?? '',
          modeName: activeMode?.name ?? (es ? 'Día personalizado' : 'Custom Day'),
          shutdownMinute: shutdown.shutdown_minute,
          shutdownLabel: formatMinute(shutdown.shutdown_minute),
          currentMinute: clock.minuteOfDay,
          nowLabel: formatMinute(clock.minuteOfDay),
          defaultEndLabel: formatMinute(Math.min(1440, (isCurrentDay ? clock.minuteOfDay : 540) + 60)),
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
            .map((g) => {
              const nextMs = g.has_milestones ? getNextMilestone(milestones, g.id) : null;
              return {
                id: g.id,
                title: g.title,
                areaId: g.area_id,
                areaName: areaById.get(g.area_id)?.name ?? g.area,
                nextMilestone: nextMs?.title ?? '',
              };
            }),
          blocks: schedule.blocks.map((b) => {
            const goal = b.goal_id ? goalById.get(b.goal_id) : undefined;
            const nextMs =
              goal && goal.has_milestones ? getNextMilestone(milestones, goal.id) : null;
            const frictionTag = b.friction_tag ?? '';
            const resolvedArea = resolveBlockArea(b);
            return {
              id: b.id,
              title: b.title,
              category: b.category,
              categoryLabel: categoryLabel(b.category, locale),
              areaId: resolvedArea.areaId,
              areaLabel: resolvedArea.areaLabel,
              timeRange: `${formatMinute(b.start_minute)} – ${formatMinute(b.end_minute)}`,
              startText: formatMinute(b.start_minute),
              endText: formatMinute(b.end_minute),
              durationMinutes: blockDurationMinutes(b.start_minute, b.end_minute),
              status: b.status,
              statusLabel: formatBlockStatusLabel(b.status, b.actual_minutes, b.moved_to_date, locale),
              actualMinutes: b.actual_minutes,
              movedToDate: b.moved_to_date ?? '',
              isOvertime: b.is_overtime,
              frictionTag,
              frictionLabel: b.friction_tag ? frictionLabel(b.friction_tag, locale) : '',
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
            targetLabel: formatGoalTargetLabel(g.target_unit, g.weekly_target, locale),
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
    [blockId, rawStatus, actualMinutes, rawGoalId, rawFrictionTag, frictionNote, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    if (!VALID_STATUSES.has(rawStatus)) {
      return { ok: false, error: 'Unsupported block status.' };
    }
    const status = rawStatus as BlockStatus;
    const MAX_DAY_MINUTES = 1440;
    if (status === 'partial' && (!Number.isFinite(actualMinutes) || actualMinutes <= 0 || actualMinutes > MAX_DAY_MINUTES)) {
      return { ok: false, error: 'Enter actual minutes between 1 and 1440 for a partial block.' };
    }

    const goalIdUpdate =
      status === 'done' || status === 'partial' || status === 'planned'
        ? rawGoalId.trim() || null
        : undefined;

    await useDb(storage, (db) =>
      updateBlockStatus(
        db,
        blockId,
        status,
        status === 'partial' ? Math.round(actualMinutes) : null,
        normalizeFrictionTag(rawFrictionTag),
        frictionNote.trim(),
        nowMs,
        goalIdUpdate,
      ),
    );
    return { ok: true, error: '' };
  },

  rescheduleBlock: async (
    [blockId, startText, endText, rawFrictionTag, frictionNote, locale, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const startMinute = parseTimeText(startText);
    const endMinute = parseTimeText(endText);
    if (startMinute === null || endMinute === null) {
      return {
        ok: false,
        error: es ? 'Use formato HH:MM, por ejemplo 14:30.' : 'Use HH:MM format, for example 14:30.',
      };
    }
    if (endMinute <= startMinute) {
      return {
        ok: false,
        error: es ? 'La hora de fin debe ser posterior al inicio.' : 'End time must be after start time.',
      };
    }

    try {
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
    } catch (err) {
      if (err instanceof BlockOverlapError) {
        return {
          ok: false,
          error: formatOverlapMessage(
            err.conflictTitle,
            err.conflictStartMinute,
            err.conflictEndMinute,
            locale,
          ),
        };
      }
      return { ok: false, error: err instanceof Error ? err.message : 'Could not reschedule block.' };
    }
  },

  moveBlock: async (
    [blockId, targetDateKey, startText, endText, rawFrictionTag, frictionNote, locale, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTargetDate = targetDateKey.trim();
    try {
      parseDateKey(cleanTargetDate);
    } catch {
      return {
        ok: false,
        error: es
          ? 'Elija una fecha válida (YYYY-MM-DD).'
          : 'Choose a valid calendar date (YYYY-MM-DD).',
      };
    }

    let targetStartMinute: number | undefined;
    let targetEndMinute: number | undefined;
    const cleanStart = startText.trim();
    const cleanEnd = endText.trim();
    if (cleanStart !== '' || cleanEnd !== '') {
      const parsedStart = parseTimeText(cleanStart);
      const parsedEnd = parseTimeText(cleanEnd);
      if (parsedStart === null || parsedEnd === null) {
        return {
          ok: false,
          error: es ? 'Use formato HH:MM, por ejemplo 14:30.' : 'Use HH:MM format, for example 14:30.',
        };
      }
      if (parsedEnd <= parsedStart) {
        return {
          ok: false,
          error: es ? 'La hora de fin debe ser posterior al inicio.' : 'End time must be after start time.',
        };
      }
      targetStartMinute = parsedStart;
      targetEndMinute = parsedEnd;
    }

    try {
      await useDb(storage, (db) =>
        moveBlockToDate(
          db,
          blockId,
          cleanTargetDate,
          normalizeFrictionTag(rawFrictionTag),
          frictionNote.trim(),
          nowMs,
          undefined,
          targetStartMinute,
          targetEndMinute,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      if (err instanceof BlockOverlapError) {
        return {
          ok: false,
          error: formatOverlapMessage(
            err.conflictTitle,
            err.conflictStartMinute,
            err.conflictEndMinute,
            locale,
          ),
        };
      }
      return { ok: false, error: err instanceof Error ? err.message : 'Could not move block.' };
    }
  },

  createAdHocBlock: async (
    [dateKey, title, rawCategory, startText, endText, goalId, isOvertime, rawFrictionTag, frictionNote, locale, nowMs],
    store,
    storage,
  ) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return { ok: false, error: es ? 'Ingrese un título para el bloque.' : 'Enter a block title.' };
    }
    const startMinute = parseTimeText(startText);
    const endMinute = parseTimeText(endText);
    if (startMinute === null || endMinute === null) {
      return {
        ok: false,
        error: es ? 'Use formato HH:MM, por ejemplo 20:00.' : 'Use HH:MM format, for example 20:00.',
      };
    }
    if (endMinute <= startMinute) {
      return {
        ok: false,
        error: es ? 'La hora de fin debe ser posterior al inicio.' : 'End time must be after start time.',
      };
    }

    try {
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
            userId: session.user.id,
          },
          nowMs,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      if (err instanceof BlockOverlapError) {
        return {
          ok: false,
          error: formatOverlapMessage(
            err.conflictTitle,
            err.conflictStartMinute,
            err.conflictEndMinute,
            locale,
          ),
        };
      }
      return { ok: false, error: err instanceof Error ? err.message : 'Could not create block.' };
    }
  },

  changeDayMode: async ([dateKey, modeId, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) => switchDayMode(db, dateKey, modeId, nowMs, undefined, session.user.id));
    return { ok: true, error: '' };
  },

  toggleHabit: async ([habitId, dateKey, completed, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) =>
      toggleHabitLog(db, habitId, dateKey, completed, nowMs, undefined, session.user.id),
    );
    return { ok: true, error: '' };
  },

  finishShutdown: async ([dateKey, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) => completeDayShutdown(db, dateKey, nowMs));
    return { ok: true, error: '' };
  },
};
