import type { Sources } from '../../../app.contract.d.ts';
import {
  addGoalMilestone,
  archiveGoalById,
  createGoal,
  deleteGoalMilestone,
  getWeeklyOverview,
  listGoalMilestones,
  listGoals,
  toggleGoalMilestone,
  updateGoal,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { getIsoWeekStart } from '../../domain/dates.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import {
  areaLabel,
  formatGoalTargetLabel,
  formatMinutesCompact,
  localClockInfo,
  normalizeGoalArea,
  normalizeGoalUnit,
} from '../shared/format.ts';

function emptyGoalsView(weekStartKey: string) {
  return {
    weekStartKey,
    goals: [],
  };
}

const MAX_WEEKLY_TARGET = 10_080;

export const goalsSources: Pick<
  Sources,
  | 'loadGoalsView'
  | 'saveNewGoal'
  | 'saveGoalEdit'
  | 'archiveGoalItem'
  | 'createMilestone'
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
        const [goals, milestones, weekly] = await Promise.all([
          listGoals(db),
          listGoalMilestones(db),
          getWeeklyOverview(db, weekStartKey),
        ]);

        const progressById = new Map(weekly.goals.map((g) => [g.goal_id, g]));

        return {
          weekStartKey,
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
                area: g.area,
                areaLabel: areaLabel(g.area, locale),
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
    [title, rawArea, rawTargetUnit, weeklyTarget, hasMilestones, nowMs],
    store,
    storage,
  ) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a goal title.' };
    if (!Number.isFinite(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > MAX_WEEKLY_TARGET) {
      return { ok: false, error: 'Enter a weekly target between 1 and 10080.' };
    }
    await useDb(storage, (db) =>
      createGoal(
        db,
        {
          title: cleanTitle,
          area: normalizeGoalArea(rawArea),
          targetUnit: normalizeGoalUnit(rawTargetUnit),
          weeklyTarget: Math.round(weeklyTarget),
          hasMilestones,
        },
        nowMs,
        undefined,
        session.user.id,
      ),
    );
    return { ok: true, error: '' };
  },

  saveGoalEdit: async (
    [goalId, title, rawArea, rawTargetUnit, weeklyTarget, hasMilestones, archived, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a goal title.' };
    if (!Number.isFinite(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > MAX_WEEKLY_TARGET) {
      return { ok: false, error: 'Enter a weekly target between 1 and 10080.' };
    }
    await useDb(storage, (db) =>
      updateGoal(
        db,
        goalId,
        {
          title: cleanTitle,
          area: normalizeGoalArea(rawArea),
          targetUnit: normalizeGoalUnit(rawTargetUnit),
          weeklyTarget: Math.round(weeklyTarget),
          hasMilestones,
          archived,
        },
        nowMs,
      ),
    );
    return { ok: true, error: '' };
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

  createMilestone: async ([goalId, title, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a milestone title.' };
    await useDb(storage, (db) =>
      addGoalMilestone(db, goalId, cleanTitle, nowMs, undefined, session.user.id),
    );
    return { ok: true, error: '' };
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
