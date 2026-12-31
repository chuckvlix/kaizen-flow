import type { Locale, StringKey } from './i18n';
import { t } from './i18n';

export const BLOCK_COLORS = [
  'default',
  'obsidian',
  'slate',
  'stone',
  'steel',
  'sage',
  'sand',
] as const;

export type BlockColor = (typeof BLOCK_COLORS)[number];

export const FRICTION_TAGS = [
  'unexpected_errand',
  'low_energy',
  'block_too_long',
  'urgent_deadline',
  'interruption',
  'overestimated',
] as const;

export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minute)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function parseTimeInput(raw: string): number | null {
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h === 24 && m === 0) return 1440;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function localDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysLocal(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function localUtcOffsetMinutes(): number {
  // JS getTimezoneOffset() returns UTC - local; invert to local - UTC.
  return -new Date().getTimezoneOffset();
}

export function formatMinutesCompact(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function formatDateHeading(dateKey: string, locale: Locale): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function formatLastSynced(epochMs: number, locale: Locale): string {
  if (!epochMs || epochMs <= 0) return '';
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
  }).format(new Date(epochMs));
}

export function weekdayShortLabels(locale: Locale): string[] {
  return [
    t(locale, 'modeDetail.sun'),
    t(locale, 'modeDetail.mon'),
    t(locale, 'modeDetail.tue'),
    t(locale, 'modeDetail.wed'),
    t(locale, 'modeDetail.thu'),
    t(locale, 'modeDetail.fri'),
    t(locale, 'modeDetail.sat'),
  ];
}

export function formatWeekdays(weekdays: number[], locale: Locale): string {
  if (weekdays.length === 0) return t(locale, 'common.none');
  const labels = weekdayShortLabels(locale);
  return weekdays.map((d) => labels[d] ?? String(d)).join(', ');
}

export function blockColorClass(color: string): string {
  switch (color) {
    case 'obsidian':
      return 'block-obsidian';
    case 'slate':
      return 'block-slate';
    case 'stone':
      return 'block-stone';
    case 'steel':
      return 'block-steel';
    case 'sage':
      return 'block-sage';
    case 'sand':
      return 'block-sand';
    default:
      return '';
  }
}

export function blockSwatchHex(color: string): string {
  switch (color) {
    case 'obsidian':
      return '#18191c';
    case 'slate':
      return '#3b414c';
    case 'stone':
      return '#eceae4';
    case 'steel':
      return '#e4e9ef';
    case 'sage':
      return '#e5ece7';
    case 'sand':
      return '#efeae2';
    default:
      return '#ffffff';
  }
}

export function frictionLabel(tag: string, locale: Locale): string {
  const key = `friction.${tag}` as StringKey;
  return t(locale, key);
}

export function categoryLabel(category: string, locale: Locale): string {
  const key = `cat.${category}` as StringKey;
  return t(locale, key);
}
