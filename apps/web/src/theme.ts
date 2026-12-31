export type ThemeChoice = 'system' | 'light' | 'dark';

export const COLOR_SCHEME_STORAGE_KEY = 'color-scheme';

export function metaContentForTheme(choice: ThemeChoice): string {
  return choice === 'system' ? 'light dark' : choice;
}

export function parseStoredTheme(raw: string | null | undefined): ThemeChoice {
  if (raw === 'light' || raw === 'dark') return raw;
  return 'system';
}

export function readStoredTheme(): ThemeChoice {
  try {
    return parseStoredTheme(localStorage.getItem(COLOR_SCHEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function applyThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'system') {
      localStorage.removeItem(COLOR_SCHEME_STORAGE_KEY);
    } else {
      localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, choice);
    }
  } catch {
    // Keep applying visually even if persistence fails.
  }
  if (typeof document !== 'undefined') {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = metaContentForTheme(choice);
    }
  }
}
