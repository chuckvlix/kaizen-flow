import { formatDateKey } from '../../domain/dates.ts';
import type {
  BlockCategory,
  BlockStatus,
  FrictionTag,
  GoalArea,
  GoalTargetUnit,
} from '../../domain/types.ts';

export const CATEGORY_LABELS: Record<BlockCategory, string> = {
  deep_work: 'Deep Work',
  study: 'Study',
  exercise: 'Exercise',
  rest: 'Rest',
  custom: 'Custom',
};

export const AREA_LABELS: Record<GoalArea, string> = {
  study: 'Study',
  work: 'Work',
  exercise: 'Exercise',
  personal: 'Personal',
};

export const FRICTION_LABELS: Record<FrictionTag, string> = {
  unexpected_errand: 'Errand / Emergency',
  low_energy: 'Low Energy',
  block_too_long: 'Block Too Long',
  urgent_deadline: 'Urgent Deadline',
  interruption: 'Interruption',
  overestimated: 'Overestimated',
};

export const VALID_CATEGORIES = new Set<string>(['deep_work', 'study', 'exercise', 'rest', 'custom']);
export const VALID_STATUSES = new Set<string>(['planned', 'done', 'partial', 'moved', 'skipped']);
export const VALID_AREAS = new Set<string>(['study', 'work', 'exercise', 'personal']);
export const VALID_UNITS = new Set<string>(['minutes', 'sessions']);
export const VALID_FRICTIONS = new Set<string>([
  'unexpected_errand',
  'low_energy',
  'block_too_long',
  'urgent_deadline',
  'interruption',
  'overestimated',
]);

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

export function formatMinutesCompact(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hrs = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}

export function formatBlockStatusLabel(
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

export function normalizeFrictionTag(raw: string): FrictionTag | null {
  const trimmed = raw.trim();
  return VALID_FRICTIONS.has(trimmed) ? (trimmed as FrictionTag) : null;
}

export function normalizeCategory(raw: string): BlockCategory {
  return VALID_CATEGORIES.has(raw) ? (raw as BlockCategory) : 'custom';
}

export function normalizeGoalArea(raw: string): GoalArea {
  return VALID_AREAS.has(raw) ? (raw as GoalArea) : 'personal';
}

export function normalizeGoalUnit(raw: string): GoalTargetUnit {
  return VALID_UNITS.has(raw) ? (raw as GoalTargetUnit) : 'minutes';
}

export function formatWeekdaysLabel(weekdays: number[]): string {
  const sorted = Array.from(new Set(weekdays.filter((w) => w >= 0 && w <= 6))).sort((a, b) => a - b);
  if (sorted.length === 0) return 'Manual only';
  if (sorted.length === 7) return 'Every day';
  if (sorted.join(',') === '1,2,3,4,5') return 'Mon–Fri';
  if (sorted.join(',') === '0,6') return 'Sat–Sun';
  return sorted.map((w) => WEEKDAY_SHORT[w]).join(', ');
}
