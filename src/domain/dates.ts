const MS_PER_DAY = 86_400_000;

/** Parse a YYYY-MM-DD date key into a UTC Date at 00:00:00Z. */
export function parseDateKey(dateKey: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    throw new Error(`Invalid date key: "${dateKey}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: "${dateKey}"`);
  }
  return d;
}

/** Format a UTC Date into a YYYY-MM-DD date key. */
export function formatDateKey(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Return the weekday number (0 = Sunday .. 6 = Saturday) for a YYYY-MM-DD key. */
export function getWeekday(dateKey: string): number {
  return parseDateKey(dateKey).getUTCDay();
}

/** Return a YYYY-MM-DD key shifted by `deltaDays` calendar days. */
export function addDays(dateKey: string, deltaDays: number): string {
  const utcMs = parseDateKey(dateKey).getTime() + deltaDays * MS_PER_DAY;
  return formatDateKey(new Date(utcMs));
}

/** Return the Monday YYYY-MM-DD key of the ISO week containing `dateKey`. */
export function getIsoWeekStart(dateKey: string): string {
  const weekday = getWeekday(dateKey);
  // Shift Sunday (0) back 6 days, Monday (1) back 0 days, ..., Saturday (6) back 5 days.
  const offsetFromMonday = (weekday + 6) % 7;
  return addDays(dateKey, -offsetFromMonday);
}

/** Return the 7 ordered YYYY-MM-DD keys (Monday..Sunday) for the ISO week of `weekStartKey`. */
export function getIsoWeekDates(weekStartKey: string): string[] {
  const monday = getIsoWeekStart(weekStartKey);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Format a minute-of-day integer [0..1440] as 24h "HH:MM". */
export function formatMinute(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Compute positive duration in minutes for a block. */
export function blockDurationMinutes(startMinute: number, endMinute: number): number {
  return Math.max(0, endMinute - startMinute);
}

/** Validate an optional YYYY-MM-DD date string (blank/null maps to null). */
export function normalizeOptionalDateKey(
  raw: string | null | undefined,
): { ok: true; value: string | null } | { ok: false } {
  const clean = (raw ?? '').trim();
  if (!clean) return { ok: true, value: null };
  try {
    parseDateKey(clean);
    return { ok: true, value: clean };
  } catch {
    return { ok: false };
  }
}
