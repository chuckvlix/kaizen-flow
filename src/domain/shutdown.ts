import type { BlockCategory, DayBlock, DayInstance, ShutdownState } from './types.ts';

/** Categories considered productive effort (subject to soft shutdown and overtime guards). */
export function isProductiveCategory(category: BlockCategory): boolean {
  return category !== 'rest';
}

/** Evaluate whether guided soft shutdown is active and list remaining planned productive blocks. */
export function evaluateShutdownState(
  instance: DayInstance,
  blocks: DayBlock[],
  currentMinute: number,
): ShutdownState {
  const isClosed = instance.shutdown_completed_at !== null;
  const isShutdownActive = !isClosed && currentMinute >= instance.shutdown_minute;

  const pendingProductiveBlocks = blocks
    .filter(
      (b) =>
        b.deleted_at === null &&
        b.date_key === instance.date_key &&
        b.status === 'planned' &&
        isProductiveCategory(b.category),
    )
    .sort((a, b) => a.start_minute - b.start_minute);

  return {
    is_shutdown_active: isShutdownActive,
    is_closed: isClosed,
    shutdown_minute: instance.shutdown_minute,
    pending_productive_blocks: pendingProductiveBlocks,
  };
}

/**
 * Determine whether adding or starting a block requires an explicit overtime
 * confirmation warning (past shutdown hour or after the day was closed).
 */
export function requiresOvertimeConfirmation(
  instance: DayInstance,
  currentMinute: number,
  category: BlockCategory,
): boolean {
  if (!isProductiveCategory(category)) return false;
  return instance.shutdown_completed_at !== null || currentMinute >= instance.shutdown_minute;
}
