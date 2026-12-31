import en from '../../../shared/strings/en.json';
import es from '../../../shared/strings/es.json';

export type Locale = 'en' | 'es';
export type StringKey = keyof typeof en;

const LOCALE_STORAGE_KEY = 'kaizen.locale';
const DICTS: Record<Locale, Record<string, string>> = { en, es };

export function detectInitialLocale(navLanguage?: string): Locale {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'es') return saved;
  } catch {
    // Ignore storage access errors.
  }
  const lang = (navLanguage ?? (typeof navigator !== 'undefined' ? navigator.language : 'en')).toLowerCase();
  return lang.startsWith('es') ? 'es' : 'en';
}

export function persistLocale(locale: Locale): void {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage access errors.
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

export function t(
  locale: Locale,
  key: StringKey,
  params?: Record<string, string | number>,
): string {
  const dict = DICTS[locale] ?? en;
  let template = dict[key] ?? en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

export function getAllKeys(locale: Locale): string[] {
  return Object.keys(DICTS[locale]).sort();
}
