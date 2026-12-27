import type { Sources } from '../../../app.contract.d.ts';
import {
  AreaInUseError,
  DuplicateAreaError,
  archiveGoalById,
  countGoalsByArea,
  countTemplatesByArea,
  createGoal,
  createGoalArea,
  deleteGoalArea,
  deleteGoalById,
  getGoalLifetimeEfforts,
  getWeeklyOverview,
  listGoalAreas,
  listGoals,
  reorderGoals,
  setGoalCompleted,
  updateGoal,
  updateGoalArea,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { getIsoWeekStart, normalizeOptionalDateKey } from '../../domain/dates.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import {
  areaLabel,
  formatDueDateLabel,
  formatGoalDeadlineBadge,
  formatGoalTargetLabel,
  formatLifetimeEffortLabel,
  formatMinutesCompact,
  isSpanishLocale,
  localClockInfo,
  normalizeGoalUnit,
} from '../shared/format.ts';

function emptyGoalsView(weekStartKey: string) {
  return {
    weekStartKey,
    areas: [],
    goals: [],
    completedGoals: [],
  };
}

const MAX_WEEKLY_TARGET = 10_080;

function formatAreaError(err: unknown, locale: string, fallbackEn: string, fallbackEs: string): string {
  const es = isSpanishLocale(locale);
  if (err instanceof AreaInUseError) {
    if (err.goalCount > 0 && err.templateCount > 0) {
      return es
        ? `No se puede eliminar esta área porque tiene ${err.goalCount} ${err.goalCount === 1 ? 'meta' : 'metas'} y ${err.templateCount} ${err.templateCount === 1 ? 'bloque de tiempo asociado' : 'bloques de tiempo asociados'}.`
        : `Cannot delete this area because ${err.goalCount} ${err.goalCount === 1 ? 'goal' : 'goals'} and ${err.templateCount} ${err.templateCount === 1 ? 'time block' : 'time blocks'} still belong to it.`;
    }
    if (err.templateCount > 0) {
      return es
        ? `No se puede eliminar esta área porque tiene ${err.templateCount} ${err.templateCount === 1 ? 'bloque de tiempo asociado' : 'bloques de tiempo asociados'}.`
        : `Cannot delete this area because ${err.templateCount} ${err.templateCount === 1 ? 'time block still belongs' : 'time blocks still belong'} to it.`;
    }
    return es
      ? `No se puede eliminar esta área porque tiene ${err.goalCount} ${err.goalCount === 1 ? 'meta asociada' : 'metas asociadas'}.`
      : `Cannot delete this area because ${err.goalCount} ${err.goalCount === 1 ? 'goal still belongs' : 'goals still belong'} to it.`;
  }
  if (err instanceof DuplicateAreaError) {
    return es ? 'Ya existe un área con ese nombre.' : err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return es ? fallbackEs : fallbackEn;
}

export const goalsSources: Pick<
  Sources,
  | 'loadGoalsView'
  | 'saveNewGoal'
  | 'saveGoalEdit'
  | 'toggleGoalCompleteItem'
  | 'archiveGoalItem'
  | 'deleteGoalItem'
  | 'reorderGoalItem'
  | 'createAreaItem'
  | 'renameAreaItem'
  | 'deleteAreaItem'
> = {
  loadGoalsView: async ([dateKey, utcOffsetMinutes, locale, nowMs], store, storage) => {
    const epochMs = Number.isFinite(nowMs) ? nowMs : 0;
    const clock = localClockInfo(epochMs, utcOffsetMinutes);
    const activeDate = dateKey || clock.dateKey;
    const weekStartKey = getIsoWeekStart(activeDate);
    if (!getStoredSession(store)) {
      return emptyGoalsView(weekStartKey);
    }

    try {
      return await useDb(storage, async (db) => {
        const [areas, areaCounts, templateCounts, goals, weekly, efforts] = await Promise.all([
          listGoalAreas(db),
          countGoalsByArea(db),
          countTemplatesByArea(db),
          listGoals(db),
          getWeeklyOverview(db, weekStartKey),
          getGoalLifetimeEfforts(db),
        ]);

        const areaNameById = new Map(areas.map((a) => [a.id, a.name]));
        const progressById = new Map(weekly.goals.map((g) => [g.goal_id, g]));

        const mapGoalItem = (g: (typeof goals)[number]) => {
          const prog = progressById.get(g.id);
          const effort = efforts.get(g.id) ?? { total_minutes: 0, total_sessions: 0 };
          const completedDateKey =
            g.completed_at !== null
              ? localClockInfo(g.completed_at, utcOffsetMinutes).dateKey
              : null;
          const badge = formatGoalDeadlineBadge(
            g.target_date,
            activeDate,
            completedDateKey,
            locale,
          );
          return {
            id: g.id,
            title: g.title,
            areaId: g.area_id,
            area: g.area,
            areaLabel: areaNameById.get(g.area_id) ?? areaLabel(g.area, locale),
            targetUnit: g.target_unit,
            weeklyTarget: g.weekly_target,
            earned: prog?.earned ?? 0,
            earnedLabel:
              g.target_unit === 'minutes'
                ? formatMinutesCompact(prog?.earned ?? 0)
                : `${prog?.earned ?? 0}`,
            targetLabel: formatGoalTargetLabel(g.target_unit, g.weekly_target, locale),
            partialCount: prog?.partial_count ?? 0,
            ratio: prog?.ratio ?? 0,
            targetDate: g.target_date ?? '',
            deadlineLabel: badge.label,
            isOverdue: badge.isOverdue,
            isOnTime: badge.isOnTime,
            completed: g.completed_at !== null,
            completedDateLabel: completedDateKey ? formatDueDateLabel(completedDateKey, locale) : '',
            totalEffortLabel: formatLifetimeEffortLabel(
              effort.total_minutes,
              effort.total_sessions,
              locale,
            ),
          };
        };

        const nonArchived = goals.filter((g) => !g.archived);
        const activeGoals = nonArchived.filter((g) => g.completed_at === null);
        const completed = nonArchived
          .filter((g) => g.completed_at !== null)
          .sort((a, b) => (b.completed_at ?? 0) - (a.completed_at ?? 0));

        return {
          weekStartKey,
          areas: areas.map((a) => {
            const goalCount = areaCounts.get(a.id) ?? 0;
            const templateCount = templateCounts.get(a.id) ?? 0;
            return {
              id: a.id,
              name: a.name,
              goalCount,
              canDelete: goalCount === 0 && templateCount === 0,
            };
          }),
          goals: activeGoals.map((g, idx) => ({
            ...mapGoalItem(g),
            prevId: idx > 0 ? activeGoals[idx - 1].id : '',
            nextId: idx < activeGoals.length - 1 ? activeGoals[idx + 1].id : '',
          })),
          completedGoals: completed.map((g) => ({
            ...mapGoalItem(g),
            prevId: '',
            nextId: '',
          })),
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return emptyGoalsView(weekStartKey);
      }
      throw err;
    }
  },

  saveNewGoal: async (
    [title, areaId, rawTargetUnit, weeklyTarget, targetDate, nowMs],
    store,
    storage,
  ) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a goal title.' };
    if (!areaId.trim()) return { ok: false, error: 'Choose a goal area.' };
    const targetUnit = normalizeGoalUnit(rawTargetUnit);
    if (
      targetUnit === 'sessions'
        ? !Number.isFinite(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > 7
        : !Number.isFinite(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > MAX_WEEKLY_TARGET
    ) {
      return {
        ok: false,
        error:
          targetUnit === 'sessions'
            ? 'Choose between 1 and 7 weekly sessions.'
            : 'Enter a weekly target between 1 and 10080.',
      };
    }
    const checkedDate = normalizeOptionalDateKey(targetDate);
    if (!checkedDate.ok) {
      return { ok: false, error: 'Enter a valid target date (YYYY-MM-DD).' };
    }
    try {
      await useDb(storage, (db) =>
        createGoal(
          db,
          {
            title: cleanTitle,
            areaId: areaId.trim(),
            area: '',
            targetUnit,
            weeklyTarget: Math.round(weeklyTarget),
            targetDate: checkedDate.value,
          },
          nowMs,
          undefined,
          session.user.id,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not save goal.' };
    }
  },

  saveGoalEdit: async (
    [goalId, title, areaId, rawTargetUnit, weeklyTarget, targetDate, archived, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a goal title.' };
    if (!areaId.trim()) return { ok: false, error: 'Choose a goal area.' };
    const targetUnit = normalizeGoalUnit(rawTargetUnit);
    if (
      targetUnit === 'sessions'
        ? !Number.isFinite(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > 7
        : !Number.isFinite(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > MAX_WEEKLY_TARGET
    ) {
      return {
        ok: false,
        error:
          targetUnit === 'sessions'
            ? 'Choose between 1 and 7 weekly sessions.'
            : 'Enter a weekly target between 1 and 10080.',
      };
    }
    const checkedDate = normalizeOptionalDateKey(targetDate);
    if (!checkedDate.ok) {
      return { ok: false, error: 'Enter a valid target date (YYYY-MM-DD).' };
    }
    try {
      await useDb(storage, (db) =>
        updateGoal(
          db,
          goalId,
          {
            title: cleanTitle,
            areaId: areaId.trim(),
            area: '',
            targetUnit,
            weeklyTarget: Math.round(weeklyTarget),
            targetDate: checkedDate.value,
            archived,
          },
          nowMs,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not update goal.' };
    }
  },

  toggleGoalCompleteItem: async ([goalId, completed, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => setGoalCompleted(db, goalId, completed, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not update goal status.' };
    }
  },

  archiveGoalItem: async ([goalId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => archiveGoalById(db, goalId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not archive goal.' };
    }
  },

  deleteGoalItem: async ([goalId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => deleteGoalById(db, goalId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not delete goal.' };
    }
  },

  reorderGoalItem: async ([sourceGoalId, targetGoalId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => reorderGoals(db, sourceGoalId, targetGoalId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not reorder goals.' };
    }
  },

  createAreaItem: async ([name, locale, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanName = name.trim();
    if (!cleanName) {
      return { ok: false, error: es ? 'Ingrese un nombre para el área.' : 'Enter an area name.' };
    }
    try {
      await useDb(storage, (db) =>
        createGoalArea(db, cleanName, nowMs, undefined, session.user.id),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return {
        ok: false,
        error: formatAreaError(err, locale, 'Could not create area.', 'No se pudo crear el área.'),
      };
    }
  },

  renameAreaItem: async ([areaId, name, locale, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanName = name.trim();
    if (!cleanName) {
      return { ok: false, error: es ? 'Ingrese un nombre para el área.' : 'Enter an area name.' };
    }
    try {
      await useDb(storage, (db) => updateGoalArea(db, areaId, cleanName, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return {
        ok: false,
        error: formatAreaError(err, locale, 'Could not update area.', 'No se pudo actualizar el área.'),
      };
    }
  },

  deleteAreaItem: async ([areaId, locale, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => deleteGoalArea(db, areaId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return {
        ok: false,
        error: formatAreaError(err, locale, 'Could not delete area.', 'No se pudo eliminar el área.'),
      };
    }
  },
};
