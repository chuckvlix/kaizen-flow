import type { Sources } from '../../../app.contract.d.ts';
import {
  addGoalMilestone,
  createGoal,
  deleteGoalMilestone,
  ensureSeeded,
  getWeeklyOverview,
  listGoalMilestones,
  listGoals,
  toggleGoalMilestone,
  updateGoal,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { getIsoWeekStart } from '../../domain/dates.ts';
import {
  AREA_LABELS,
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

export const goalsSources: Pick<
  Sources,
  | 'loadGoalsView'
  | 'saveNewGoal'
  | 'saveGoalEdit'
  | 'createMilestone'
  | 'toggleMilestoneItem'
  | 'removeMilestoneItem'
> = {
  loadGoalsView: async ([dateKey, utcOffsetMinutes, minuteTick], _store, storage) => {
    const epochMs = minuteTick * 60_000;
    const clock = localClockInfo(epochMs, utcOffsetMinutes);
    const activeDate = dateKey || clock.dateKey;
    const weekStartKey = getIsoWeekStart(activeDate);

    try {
      return await useDb(storage, async (db) => {
        await ensureSeeded(db, epochMs);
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
                areaLabel: AREA_LABELS[g.area],
                targetUnit: g.target_unit,
                weeklyTarget: g.weekly_target,
                earned: prog?.earned ?? 0,
                earnedLabel:
                  g.target_unit === 'minutes'
                    ? formatMinutesCompact(prog?.earned ?? 0)
                    : `${prog?.earned ?? 0}`,
                targetLabel:
                  g.target_unit === 'minutes'
                    ? formatMinutesCompact(g.weekly_target)
                    : `${g.weekly_target} sess`,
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
    _store,
    storage,
  ) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a goal title.' };
    if (!Number.isFinite(weeklyTarget) || weeklyTarget < 1) {
      return { ok: false, error: 'Enter a weekly target of at least 1.' };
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
      ),
    );
    return { ok: true, error: '' };
  },

  saveGoalEdit: async (
    [goalId, title, rawArea, rawTargetUnit, weeklyTarget, hasMilestones, archived, nowMs],
    _store,
    storage,
  ) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a goal title.' };
    if (!Number.isFinite(weeklyTarget) || weeklyTarget < 1) {
      return { ok: false, error: 'Enter a weekly target of at least 1.' };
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

  createMilestone: async ([goalId, title, nowMs], _store, storage) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a milestone title.' };
    await useDb(storage, (db) => addGoalMilestone(db, goalId, cleanTitle, nowMs));
    return { ok: true, error: '' };
  },

  toggleMilestoneItem: async ([milestoneId, completed, nowMs], _store, storage) => {
    await useDb(storage, (db) => toggleGoalMilestone(db, milestoneId, completed, nowMs));
    return { ok: true, error: '' };
  },

  removeMilestoneItem: async ([milestoneId, nowMs], _store, storage) => {
    await useDb(storage, (db) => deleteGoalMilestone(db, milestoneId, nowMs));
    return { ok: true, error: '' };
  },
};
