import type { Sources } from '../../../app.contract.d.ts';
import {
  ensureSeeded,
  getKaizenReview,
  getWeeklyOverview,
  saveKaizenReview,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { addDays, getIsoWeekStart } from '../../domain/dates.ts';
import { FRICTION_LABELS, formatMinutesCompact } from '../shared/format.ts';

function emptyKaizenView(weekStartKey: string) {
  return {
    weekStartKey,
    weekEndKey: addDays(weekStartKey, 6),
    overallGoalPercent: 0,
    overallHabitPercent: 0,
    overtimeBlocks: 0,
    overtimeMinutes: 0,
    movedBlocks: 0,
    skippedBlocks: 0,
    partialBlocks: 0,
    goals: [],
    habits: [],
    frictions: [],
    keepNote: '',
    adjustNote: '',
    hasSavedReview: false,
  };
}

export const kaizenSources: Pick<Sources, 'loadKaizenView' | 'saveWeeklyReview'> = {
  loadKaizenView: async ([weekDateKey, nowMs], _store, storage) => {
    const weekStartKey = getIsoWeekStart(weekDateKey || '2026-12-14');
    const weekEndKey = addDays(weekStartKey, 6);

    try {
      return await useDb(storage, async (db) => {
        await ensureSeeded(db, nowMs);
        const [summary, review] = await Promise.all([
          getWeeklyOverview(db, weekStartKey),
          getKaizenReview(db, weekStartKey),
        ]);

        const totalFrictions = summary.friction_stats.reduce((acc, s) => acc + s.count, 0);

        return {
          weekStartKey,
          weekEndKey,
          overallGoalPercent: Math.round(summary.overall_goal_ratio * 100),
          overallHabitPercent: Math.round(summary.overall_habit_ratio * 100),
          overtimeBlocks: summary.overtime_blocks,
          overtimeMinutes: summary.overtime_minutes,
          movedBlocks: summary.moved_blocks,
          skippedBlocks: summary.skipped_blocks,
          partialBlocks: summary.partial_blocks,
          goals: summary.goals.map((g) => ({
            goalId: g.goal_id,
            title: g.title,
            area: g.area,
            targetUnit: g.target_unit,
            earnedLabel:
              g.target_unit === 'minutes' ? formatMinutesCompact(g.earned) : `${g.earned}`,
            targetLabel:
              g.target_unit === 'minutes'
                ? formatMinutesCompact(g.weekly_target)
                : `${g.weekly_target} sess`,
            ratio: g.ratio,
            nextMilestone: g.next_milestone_title ?? '',
          })),
          habits: summary.habits.map((h) => ({
            habitId: h.habit_id,
            title: h.title,
            completedDays: h.completed_days,
            targetDays: h.weekly_target_days,
            ratio: h.ratio,
          })),
          frictions: summary.friction_stats.map((f) => ({
            tag: f.tag,
            label: FRICTION_LABELS[f.tag],
            count: f.count,
            ratio: totalFrictions > 0 ? f.count / totalFrictions : 0,
          })),
          keepNote: review?.keep_note ?? '',
          adjustNote: review?.adjust_note ?? '',
          hasSavedReview: review !== null,
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return emptyKaizenView(weekStartKey);
      }
      throw err;
    }
  },

  saveWeeklyReview: async ([weekStartKey, keepNote, adjustNote, nowMs], _store, storage) => {
    const cleanKeep = keepNote.trim();
    const cleanAdjust = adjustNote.trim();
    if (!cleanKeep && !cleanAdjust) {
      return { ok: false, error: 'Add at least one note before saving your weekly review.' };
    }
    await useDb(storage, (db) =>
      saveKaizenReview(db, getIsoWeekStart(weekStartKey), cleanKeep, cleanAdjust, nowMs),
    );
    return { ok: true, error: '' };
  },
};
