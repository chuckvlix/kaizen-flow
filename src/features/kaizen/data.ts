import type { Sources } from '../../../app.contract.d.ts';
import {
  getKaizenRangeData,
  getKaizenReview,
  getWeeklyOverview,
  saveKaizenReview,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { addDays, getIsoWeekStart } from '../../domain/dates.ts';
import { computeMultiWeekKaizenTrend, normalizeKaizenWindow } from '../../domain/kaizen.ts';
import type { KaizenTrendSummary } from '../../domain/types.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import {
  formatDueDateLabel,
  formatGoalTargetLabel,
  formatMinutesCompact,
  frictionLabel,
} from '../shared/format.ts';

const PLOT_LEFT = 20;
const PLOT_RIGHT = 580;
const PLOT_TOP = 16;
const PLOT_BOTTOM = 164;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;

function formatShortWeek(weekStartKey: string): string {
  const parts = weekStartKey.split('-');
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : weekStartKey;
}

function buildLinePath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) {
    return `M ${coords[0].x} ${coords[0].y}`;
  }
  return coords.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
}

function buildTrendView(summary: KaizenTrendSummary) {
  const count = summary.weeks.length;
  const maxMinutes = Math.max(
    60,
    ...summary.weeks.map((w) => w.productive_minutes),
  );
  const slotWidth = count > 0 ? PLOT_WIDTH / count : PLOT_WIDTH;
  const barWidth = Math.max(6, Math.min(34, Math.round(slotWidth * 0.52)));

  const points = summary.weeks.map((w, idx) => {
    const x =
      count <= 1
        ? Math.round((PLOT_LEFT + PLOT_RIGHT) / 2)
        : Math.round(PLOT_LEFT + (idx / (count - 1)) * PLOT_WIDTH);
    const blockY = Math.round(PLOT_BOTTOM - w.block_completion_ratio * PLOT_HEIGHT);
    const habitY = Math.round(PLOT_BOTTOM - w.habit_consistency_ratio * PLOT_HEIGHT);
    const barHeight =
      w.productive_minutes > 0
        ? Math.max(3, Math.round((w.productive_minutes / maxMinutes) * PLOT_HEIGHT))
        : 0;
    const barY = PLOT_BOTTOM - barHeight;
    const rawBarX = Math.round(x - barWidth / 2);
    const barX = Math.max(PLOT_LEFT - 4, Math.min(PLOT_RIGHT - barWidth + 4, rawBarX));

    return {
      weekStartKey: w.week_start_key,
      shortLabel: formatShortWeek(w.week_start_key),
      x,
      blockY,
      habitY,
      barX,
      barY,
      barWidth,
      barHeight,
      blockPercent: Math.round(w.block_completion_ratio * 100),
      habitPercent: Math.round(w.habit_consistency_ratio * 100),
      hoursLabel: formatMinutesCompact(w.productive_minutes),
    };
  });

  const blocksPath = buildLinePath(points.map((p) => ({ x: p.x, y: p.blockY })));
  const habitsPath = buildLinePath(points.map((p) => ({ x: p.x, y: p.habitY })));
  const startLabel = points[0]?.shortLabel ?? '';
  const midLabel = points[Math.floor((points.length - 1) / 2)]?.shortLabel ?? '';
  const endLabel = points[points.length - 1]?.shortLabel ?? '';
  const avgWeeklyMinutes =
    summary.active_weeks > 0
      ? Math.round(summary.total_productive_minutes / summary.active_weeks)
      : 0;

  return {
    windowWeeks: summary.window_weeks,
    activeWeeks: summary.active_weeks,
    avgBlockPercent: summary.avg_block_percent,
    avgHabitPercent: summary.avg_habit_percent,
    totalHoursLabel: formatMinutesCompact(summary.total_productive_minutes),
    avgWeeklyHoursLabel: formatMinutesCompact(avgWeeklyMinutes),
    blocksPath,
    habitsPath,
    startLabel,
    midLabel,
    endLabel,
    points,
  };
}

function emptyKaizenView(weekStartKey: string, windowWeeks: 4 | 12 | 24) {
  const emptyTrend = computeMultiWeekKaizenTrend(weekStartKey, windowWeeks, [], [], []);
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
    trend: buildTrendView(emptyTrend),
  };
}

export const kaizenSources: Pick<Sources, 'loadKaizenView' | 'saveWeeklyReview'> = {
  loadKaizenView: async ([weekDateKey, rawWindowWeeks, locale, _nowMs], store, storage) => {
    const weekStartKey = getIsoWeekStart(weekDateKey || '2026-12-14');
    const weekEndKey = addDays(weekStartKey, 6);
    const windowWeeks = normalizeKaizenWindow(rawWindowWeeks);
    if (!getStoredSession(store)) {
      return emptyKaizenView(weekStartKey, windowWeeks);
    }

    const trendStartKey = addDays(weekStartKey, -(windowWeeks - 1) * 7);

    try {
      return await useDb(storage, async (db) => {
        const [summary, review, rangeData] = await Promise.all([
          getWeeklyOverview(db, weekStartKey),
          getKaizenReview(db, weekStartKey),
          getKaizenRangeData(db, trendStartKey, weekEndKey),
        ]);

        const trendSummary = computeMultiWeekKaizenTrend(
          weekStartKey,
          windowWeeks,
          rangeData.habits,
          rangeData.blocks,
          rangeData.habitLogs,
        );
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
            targetLabel: formatGoalTargetLabel(g.target_unit, g.weekly_target, locale),
            ratio: g.ratio,
            targetDateLabel: formatDueDateLabel(g.target_date, locale),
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
            label: frictionLabel(f.tag, locale),
            count: f.count,
            ratio: totalFrictions > 0 ? f.count / totalFrictions : 0,
          })),
          keepNote: review?.keep_note ?? '',
          adjustNote: review?.adjust_note ?? '',
          hasSavedReview: review !== null,
          trend: buildTrendView(trendSummary),
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return emptyKaizenView(weekStartKey, windowWeeks);
      }
      throw err;
    }
  },

  saveWeeklyReview: async ([weekStartKey, keepNote, adjustNote, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanKeep = keepNote.trim();
    const cleanAdjust = adjustNote.trim();
    if (!cleanKeep && !cleanAdjust) {
      return { ok: false, error: 'Add at least one note before saving your weekly review.' };
    }
    await useDb(storage, (db) =>
      saveKaizenReview(db, getIsoWeekStart(weekStartKey), cleanKeep, cleanAdjust, nowMs, undefined, session.user.id),
    );
    return { ok: true, error: '' };
  },
};
