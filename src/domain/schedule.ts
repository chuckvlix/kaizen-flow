import { blockDurationMinutes, getWeekday } from './dates.ts';
import type {
  DayBlock,
  DayInstance,
  DayMode,
  FrictionTag,
  GoalMilestone,
  IdGenerator,
  ModeBlock,
} from './types.ts';

/**
 * Select the default DayMode for a given calendar date.
 * Matches weekday assignment first, then `is_default`, then lowest `sort_order`.
 */
export function selectModeForDate(modes: DayMode[], dateKey: string): DayMode | null {
  const active = modes
    .filter((m) => m.deleted_at === null)
    .sort((a, b) => a.sort_order - b.sort_order);
  if (active.length === 0) return null;

  const weekday = getWeekday(dateKey);
  const byWeekday = active.find((m) => m.weekdays.includes(weekday));
  if (byWeekday) return byWeekday;

  const byDefault = active.find((m) => m.is_default);
  return byDefault ?? active[0];
}

/** Materialize a fresh DayInstance from a selected DayMode. */
export function createDayInstance(
  dateKey: string,
  mode: DayMode | null,
  nowMs: number,
  nextId: IdGenerator,
  userId: string | null = null,
): DayInstance {
  return {
    id: nextId(),
    user_id: userId,
    date_key: dateKey,
    mode_id: mode?.id ?? null,
    shutdown_minute: mode?.shutdown_minute ?? 19 * 60,
    shutdown_completed_at: null,
    reflection_note: '',
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };
}

/** Clone non-deleted template blocks from a DayMode into concrete planned DayBlocks (decoupled from goals by default). */
export function materializeDayBlocks(
  modeBlocks: ModeBlock[],
  dateKey: string,
  nowMs: number,
  nextId: IdGenerator,
  userId: string | null = null,
): DayBlock[] {
  return modeBlocks
    .filter((b) => b.deleted_at === null)
    .sort((a, b) => a.start_minute - b.start_minute || a.sort_order - b.sort_order)
    .map((mb) => ({
      id: nextId(),
      user_id: userId,
      date_key: dateKey,
      source_mode_block_id: mb.id,
      goal_id: null,
      title: mb.title,
      category: mb.category,
      start_minute: mb.start_minute,
      end_minute: mb.end_minute,
      status: 'planned',
      actual_minutes: 0,
      moved_to_date: null,
      is_overtime: false,
      friction_tag: null,
      friction_note: '',
      updated_at: nowMs,
      deleted_at: null,
      sync_state: 'pending',
    }));
}

/**
 * Plan a DayMode switch for an existing day without losing completed, partial,
 * moved, skipped, or custom ad-hoc blocks. Only unstarted `planned` blocks cloned
 * from a previous mode template (`source_mode_block_id !== null`) are soft-deleted.
 */
export function planModeSwitch(
  existingBlocks: DayBlock[],
  newModeBlocks: ModeBlock[],
  dateKey: string,
  nowMs: number,
  nextId: IdGenerator,
  userId: string | null = null,
): { deletedBlockIds: string[]; createdBlocks: DayBlock[] } {
  const deletedBlockIds = existingBlocks
    .filter(
      (b) =>
        b.deleted_at === null &&
        b.date_key === dateKey &&
        b.status === 'planned' &&
        b.source_mode_block_id !== null,
    )
    .map((b) => b.id);

  const createdBlocks = materializeDayBlocks(newModeBlocks, dateKey, nowMs, nextId, userId);
  return { deletedBlockIds, createdBlocks };
}

export interface TimeIntervalBlock {
  id: string;
  title: string;
  start_minute: number;
  end_minute: number;
}

/**
 * Find the first block whose half-open interval `[start_minute, end_minute)`
 * overlaps `[startMinute, endMinute)`. Adjacent blocks (e.g. 09:00–10:00 and 10:00–11:00)
 * do NOT overlap.
 */
export function findOverlappingBlock<T extends TimeIntervalBlock>(
  blocks: readonly T[],
  startMinute: number,
  endMinute: number,
  excludeId?: string,
): T | null {
  for (const block of blocks) {
    if (excludeId && block.id === excludeId) continue;
    if (startMinute < block.end_minute && block.start_minute < endMinute) {
      return block;
    }
  }
  return null;
}

/**
 * Plan moving a block from its current day to `targetDateKey`.
 * Marks the original block as `moved` (preserving history & optional friction tag)
 * and creates an independent `planned` block on the target day without altering DayModes.
 */
export function planMoveBlockToDate(
  sourceBlock: DayBlock,
  targetDateKey: string,
  frictionTag: FrictionTag | null,
  frictionNote: string,
  nowMs: number,
  nextId: IdGenerator,
  targetStartMinute?: number,
  targetEndMinute?: number,
): { updatedSource: DayBlock; createdTarget: DayBlock } {
  const duration = blockDurationMinutes(sourceBlock.start_minute, sourceBlock.end_minute);
  const startMinute = targetStartMinute ?? sourceBlock.start_minute;
  const endMinute = targetEndMinute ?? Math.min(1440, startMinute + duration);

  const updatedSource: DayBlock = {
    ...sourceBlock,
    status: 'moved',
    moved_to_date: targetDateKey,
    friction_tag: frictionTag,
    friction_note: frictionNote,
    updated_at: nowMs,
    sync_state: 'pending',
  };

  const createdTarget: DayBlock = {
    id: nextId(),
    user_id: sourceBlock.user_id,
    date_key: targetDateKey,
    source_mode_block_id: null,
    goal_id: sourceBlock.goal_id,
    title: sourceBlock.title,
    category: sourceBlock.category,
    start_minute: startMinute,
    end_minute: endMinute,
    status: 'planned',
    actual_minutes: 0,
    moved_to_date: null,
    is_overtime: false,
    friction_tag: null,
    friction_note: '',
    updated_at: nowMs,
    deleted_at: null,
    sync_state: 'pending',
  };

  return { updatedSource, createdTarget };
}

/** Snap a minute-of-day value to the nearest 5-minute increment clamped to [0, 1440]. */
export function snapMinuteTo5(minute: number): number {
  return Math.max(0, Math.min(1440, Math.round(minute / 5) * 5));
}

/**
 * Compute the nearest non-overlapping [startMinute, endMinute) interval when moving a block
 * by `deltaMinutes`, snapped to 5-minute steps within [0, 1440]. Clamps cleanly against
 * neighbors and jumps into free gaps when dragged past them.
 */
export function computeNonOverlappingMove(
  blocks: readonly TimeIntervalBlock[],
  blockId: string,
  origStart: number,
  origEnd: number,
  deltaMinutes: number,
): { startMinute: number; endMinute: number } {
  const duration = Math.max(5, origEnd - origStart);
  const desired = Math.max(0, Math.min(1440 - duration, snapMinuteTo5(origStart + deltaMinutes)));
  const others = blocks.filter((b) => b.id !== blockId);

  const hasOverlap = (s: number, e: number) =>
    others.some((b) => s < b.end_minute && b.start_minute < e);

  if (!hasOverlap(desired, desired + duration)) {
    return { startMinute: desired, endMinute: desired + duration };
  }

  const candidates = [
    0,
    1440 - duration,
    ...others.map((b) => b.end_minute),
    ...others.map((b) => b.start_minute - duration),
  ].filter((c) => c >= 0 && c + duration <= 1440 && !hasOverlap(c, c + duration));

  if (candidates.length === 0) {
    return { startMinute: origStart, endMinute: origEnd };
  }

  let best = candidates[0];
  for (let i = 1; i < candidates.length; i += 1) {
    const c = candidates[i];
    const distC = Math.abs(c - desired);
    const distBest = Math.abs(best - desired);
    if (distC < distBest || (distC === distBest && Math.abs(c - origStart) < Math.abs(best - origStart))) {
      best = c;
    }
  }
  return { startMinute: best, endMinute: best + duration };
}

/**
 * Compute the new [startMinute, endMinute) when dragging a block's top (start) handle,
 * snapped to 5-minute increments, enforcing >= 5 min duration and stopping at neighbors.
 */
export function computeNonOverlappingResizeStart(
  blocks: readonly TimeIntervalBlock[],
  blockId: string,
  origStart: number,
  origEnd: number,
  deltaMinutes: number,
): { startMinute: number; endMinute: number } {
  let minBound = 0;
  for (const b of blocks) {
    if (b.id !== blockId && b.end_minute <= origStart && b.end_minute > minBound) {
      minBound = b.end_minute;
    }
  }
  const desired = snapMinuteTo5(origStart + deltaMinutes);
  const startMinute = Math.max(minBound, Math.min(origEnd - 5, desired));
  return { startMinute, endMinute: origEnd };
}

/**
 * Compute the new [startMinute, endMinute) when dragging a block's bottom (end) handle,
 * snapped to 5-minute increments, enforcing >= 5 min duration and stopping at neighbors.
 */
export function computeNonOverlappingResizeEnd(
  blocks: readonly TimeIntervalBlock[],
  blockId: string,
  origStart: number,
  origEnd: number,
  deltaMinutes: number,
): { startMinute: number; endMinute: number } {
  let maxBound = 1440;
  for (const b of blocks) {
    if (b.id !== blockId && b.start_minute >= origEnd && b.start_minute < maxBound) {
      maxBound = b.start_minute;
    }
  }
  const desired = snapMinuteTo5(origEnd + deltaMinutes);
  const endMinute = Math.min(maxBound, Math.max(origStart + 5, desired));
  return { startMinute: origStart, endMinute };
}

/** Return the next incomplete milestone for a goal, ordered by `sort_order`. */
export function getNextMilestone(
  milestones: GoalMilestone[],
  goalId: string,
): GoalMilestone | null {
  const pending = milestones
    .filter((m) => m.goal_id === goalId && m.deleted_at === null && m.completed_at === null)
    .sort((a, b) => a.sort_order - b.sort_order);
  return pending[0] ?? null;
}
