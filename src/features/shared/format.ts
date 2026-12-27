import { formatDateKey, formatMinute, parseDateKey } from '../../domain/dates.ts';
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

const CATEGORY_LABELS_ES: Record<BlockCategory, string> = {
  deep_work: 'Enfoque profundo',
  study: 'Estudio',
  exercise: 'Ejercicio',
  rest: 'Descanso',
  custom: 'Personalizado',
};

export const AREA_LABELS: Record<GoalArea, string> = {
  study: 'Study',
  work: 'Work',
  exercise: 'Exercise',
  personal: 'Personal',
};

const AREA_LABELS_ES: Record<GoalArea, string> = {
  study: 'Estudio',
  work: 'Trabajo',
  exercise: 'Ejercicio',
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

const FRICTION_LABELS_ES: Record<FrictionTag, string> = {
  unexpected_errand: 'Trámite o imprevisto',
  low_energy: 'Baja energía',
  block_too_long: 'Bloque muy largo',
  urgent_deadline: 'Entrega urgente',
  interruption: 'Interrupción',
  overestimated: 'Mal estimado',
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

const WEEKDAY_SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_SHORT_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

export function isSpanishLocale(locale: string): boolean {
  return locale.trim().toLowerCase().startsWith('es');
}

export function categoryLabel(category: BlockCategory, locale = 'en'): string {
  return isSpanishLocale(locale) ? CATEGORY_LABELS_ES[category] : CATEGORY_LABELS[category];
}

export function areaLabel(area: GoalArea, locale = 'en'): string {
  return isSpanishLocale(locale) ? AREA_LABELS_ES[area] : AREA_LABELS[area];
}

export function frictionLabel(tag: FrictionTag, locale = 'en'): string {
  return isSpanishLocale(locale) ? FRICTION_LABELS_ES[tag] : FRICTION_LABELS[tag];
}

export function formatGoalTargetLabel(
  unit: GoalTargetUnit,
  target: number,
  locale = 'en',
): string {
  if (unit === 'minutes') return formatMinutesCompact(target);
  return isSpanishLocale(locale) ? `${target} ses.` : `${target} sess`;
}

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
  locale = 'en',
): string {
  const es = isSpanishLocale(locale);
  switch (status) {
    case 'done':
      return es ? 'Hecho' : 'Done';
    case 'partial':
      return es ? `Parcial · ${actualMinutes}m` : `Partial · ${actualMinutes}m`;
    case 'moved':
      return movedToDate
        ? es
          ? `Movido → ${movedToDate}`
          : `Moved → ${movedToDate}`
        : es
          ? 'Movido'
          : 'Moved';
    case 'skipped':
      return es ? 'Saltado' : 'Skipped';
    default:
      return es ? 'Pendiente' : 'Planned';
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

export function formatWeekdaysLabel(weekdays: number[], locale = 'en'): string {
  const es = isSpanishLocale(locale);
  const sorted = Array.from(new Set(weekdays.filter((w) => w >= 0 && w <= 6))).sort((a, b) => a - b);
  if (sorted.length === 0) return es ? 'Solo manual' : 'Manual only';
  if (sorted.length === 7) return es ? 'Todos los días' : 'Every day';
  if (sorted.join(',') === '1,2,3,4,5') return es ? 'Lun–Vie' : 'Mon–Fri';
  if (sorted.join(',') === '0,6') return es ? 'Sáb–Dom' : 'Sat–Sun';
  const names = es ? WEEKDAY_SHORT_ES : WEEKDAY_SHORT_EN;
  return sorted.map((w) => names[w]).join(', ');
}

const MONTH_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_SHORT_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function formatOverlapMessage(
  conflictTitle: string,
  startMinute: number,
  endMinute: number,
  locale = 'en',
): string {
  const range = `${formatMinute(startMinute)}–${formatMinute(endMinute)}`;
  return isSpanishLocale(locale)
    ? `Se solapa con «${conflictTitle}» (${range}).`
    : `Overlaps with "${conflictTitle}" (${range}).`;
}

/** Format an optional YYYY-MM-DD due date for compact UI display (empty string if null). */
export function formatDueDateLabel(dueDate: string | null, locale = 'en'): string {
  if (!dueDate) return '';
  try {
    const d = parseDateKey(dueDate);
    const day = d.getUTCDate();
    const month = d.getUTCMonth();
    const year = d.getUTCFullYear();
    return isSpanishLocale(locale)
      ? `${day} ${MONTH_SHORT_ES[month]} ${year}`
      : `${MONTH_SHORT_EN[month]} ${day}, ${year}`;
  } catch {
    return dueDate;
  }
}

/** Compute localized SMART Goal deadline status badge for active or completed goals. */
export function formatGoalDeadlineBadge(
  targetDate: string | null,
  todayDateKey: string,
  completedDateKey: string | null,
  locale = 'en',
): { label: string; isOverdue: boolean; isOnTime: boolean } {
  const es = isSpanishLocale(locale);
  if (completedDateKey) {
    if (!targetDate) {
      return {
        label: es
          ? `Completada · ${formatDueDateLabel(completedDateKey, locale)}`
          : `Completed · ${formatDueDateLabel(completedDateKey, locale)}`,
        isOverdue: false,
        isOnTime: true,
      };
    }
    try {
      const diffDays = Math.round(
        (parseDateKey(completedDateKey).getTime() - parseDateKey(targetDate).getTime()) / 86_400_000,
      );
      if (diffDays <= 0) {
        return {
          label: es
            ? `Completada en plazo (${formatDueDateLabel(targetDate, locale)})`
            : `Completed on time (${formatDueDateLabel(targetDate, locale)})`,
          isOverdue: false,
          isOnTime: true,
        };
      }
      return {
        label: es
          ? `Completada +${diffDays}d tras el plazo`
          : `Completed ${diffDays}d past deadline`,
        isOverdue: true,
        isOnTime: false,
      };
    } catch {
      return {
        label: formatDueDateLabel(completedDateKey, locale),
        isOverdue: false,
        isOnTime: true,
      };
    }
  }

  if (!targetDate) {
    return { label: '', isOverdue: false, isOnTime: false };
  }

  try {
    const diffDays = Math.round(
      (parseDateKey(targetDate).getTime() - parseDateKey(todayDateKey).getTime()) / 86_400_000,
    );
    const shortDate = formatDueDateLabel(targetDate, locale);
    if (diffDays < 0) {
      const late = Math.abs(diffDays);
      return {
        label: es ? `Vencida hace ${late}d · ${shortDate}` : `Overdue ${late}d · ${shortDate}`,
        isOverdue: true,
        isOnTime: false,
      };
    }
    if (diffDays === 0) {
      return {
        label: es ? `Vence hoy · ${shortDate}` : `Due today · ${shortDate}`,
        isOverdue: false,
        isOnTime: true,
      };
    }
    if (diffDays === 1) {
      return {
        label: es ? `Vence mañana · ${shortDate}` : `Due tomorrow · ${shortDate}`,
        isOverdue: false,
        isOnTime: true,
      };
    }
    return {
      label: es ? `Plazo: ${shortDate} (${diffDays}d)` : `Due ${shortDate} (${diffDays}d left)`,
      isOverdue: false,
      isOnTime: true,
    };
  } catch {
    return { label: targetDate, isOverdue: false, isOnTime: false };
  }
}

/** Format cumulative lifetime time and completed sessions logged for a SMART goal. */
export function formatLifetimeEffortLabel(
  totalMinutes: number,
  totalSessions: number,
  locale = 'en',
): string {
  const es = isSpanishLocale(locale);
  const minsText = formatMinutesCompact(Math.max(0, totalMinutes));
  const sessWord = es
    ? totalSessions === 1
      ? 'sesión'
      : 'sesiones'
    : totalSessions === 1
      ? 'session'
      : 'sessions';
  return `Total: ${minsText} · ${totalSessions} ${sessWord}`;
}
