import type { Sources } from '../../../app.contract.d.ts';
import {
  AreaInUseError,
  DuplicateAreaError,
  addGoalMilestone,
  archiveGoalById,
  countGoalsByArea,
  countTemplatesByArea,
  createGoal,
  createGoalArea,
  deleteGoalArea,
  deleteGoalMilestone,
  getWeeklyOverview,
  listGoalAreas,
  listGoalMilestones,
  listGoals,
  toggleGoalMilestone,
  updateGoal,
  updateGoalArea,
  updateGoalMilestone,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { getIsoWeekStart, normalizeOptionalDateKey } from '../../domain/dates.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import {
  areaLabel,
  formatDueDateLabel,
  formatGoalTargetLabel,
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
  };
}

const MAX_WEEKLY_TARGET = 10_080;

function formatAreaError(err: unknown, locale: string, fallbackEn: string, fallbackEs: string): string {
  const es = isSpanishLocale(locale);
  if (err instanceof AreaInUseError) {
    if (err.goalCount > 0 && err.templateCount > 0) {
      return es
        ? `No se puede eliminar esta área porque tiene ${err.goalCount} ${err.goalCount === 1 ? 'meta' : 'metas'} y ${err.templateCount} ${err.templateCount === 1 ? 'actividad' : 'actividades'} asociadas.`
        : `Cannot delete this area because ${err.goalCount} ${err.goalCount === 1 ? 'goal' : 'goals'} and ${err.templateCount} ${err.templateCount === 1 ? 'activity' : 'activities'} still belong to it.`;
    }
    if (err.templateCount > 0) {
      return es
        ? `No se puede eliminar esta área porque tiene ${err.templateCount} ${err.templateCount === 1 ? 'actividad asociada' : 'actividades asociadas'}.`
        : `Cannot delete this area because ${err.templateCount} ${err.templateCount === 1 ? 'activity still belongs' : 'activities still belong'} to it.`;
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
  | 'archiveGoalItem'
  | 'createAreaItem'
  | 'renameAreaItem'
  | 'deleteAreaItem'
  | 'createMilestone'
  | 'editMilestoneItem'
  | 'toggleMilestoneItem'
  | 'removeMilestoneItem'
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
        const [areas, areaCounts, templateCounts, goals, milestones, weekly] = await Promise.all([
          listGoalAreas(db),
          countGoalsByArea(db),
          countTemplatesByArea(db),
          listGoals(db),
          listGoalMilestones(db),
          getWeeklyOverview(db, weekStartKey),
        ]);

        const areaNameById = new Map(areas.map((a) => [a.id, a.name]));
        const progressById = new Map(weekly.goals.map((g) => [g.goal_id, g]));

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
          goals: goals
            .filter((g) => !g.archived)
            .map((g) => {
              const prog = progressById.get(g.id);
              const goalMilestones = milestones
                .filter((m) => m.goal_id === g.id)
                .sort((a, b) => a.sort_order - b.sort_order);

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
                hasMilestones: g.has_milestones,
                nextMilestone: prog?.next_milestone_title ?? '',
                milestones: goalMilestones.map((m) => ({
                  id: m.id,
                  title: m.title,
                  dueDate: m.due_date ?? '',
                  dueDateLabel: formatDueDateLabel(m.due_date, locale),
                  completed: m.completed_at !== null,
                })),
              };
            }),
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
    [title, areaId, rawTargetUnit, weeklyTarget, hasMilestones, nowMs],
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
            hasMilestones,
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
    [goalId, title, areaId, rawTargetUnit, weeklyTarget, hasMilestones, archived, nowMs],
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
            hasMilestones,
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

  archiveGoalItem: async ([goalId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => archiveGoalById(db, goalId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not archive goal.' };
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

  createMilestone: async ([goalId, title, dueDate, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a milestone title.' };
    const checkedDate = normalizeOptionalDateKey(dueDate);
    if (!checkedDate.ok) {
      return { ok: false, error: 'Enter a valid due date (YYYY-MM-DD).' };
    }
    await useDb(storage, (db) =>
      addGoalMilestone(db, goalId, cleanTitle, nowMs, undefined, session.user.id, checkedDate.value),
    );
    return { ok: true, error: '' };
  },

  editMilestoneItem: async ([milestoneId, title, dueDate, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a milestone title.' };
    const checkedDate = normalizeOptionalDateKey(dueDate);
    if (!checkedDate.ok) {
      return { ok: false, error: 'Enter a valid due date (YYYY-MM-DD).' };
    }
    try {
      await useDb(storage, (db) =>
        updateGoalMilestone(db, milestoneId, cleanTitle, checkedDate.value, nowMs),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not update milestone.' };
    }
  },

  toggleMilestoneItem: async ([milestoneId, completed, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) => toggleGoalMilestone(db, milestoneId, completed, nowMs));
    return { ok: true, error: '' };
  },

  removeMilestoneItem: async ([milestoneId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) => deleteGoalMilestone(db, milestoneId, nowMs));
    return { ok: true, error: '' };
  },
};
