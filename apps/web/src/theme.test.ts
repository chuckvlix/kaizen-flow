import { describe, expect, test } from 'bun:test';
import { metaContentForTheme, parseStoredTheme } from './theme';

describe('theme helpers', () => {
  test('maps theme choices to color-scheme meta content', () => {
    expect(metaContentForTheme('system')).toBe('light dark');
    expect(metaContentForTheme('light')).toBe('light');
    expect(metaContentForTheme('dark')).toBe('dark');
  });

  test('parses stored theme values safely', () => {
    expect(parseStoredTheme('light')).toBe('light');
    expect(parseStoredTheme('dark')).toBe('dark');
    expect(parseStoredTheme('system')).toBe('system');
    expect(parseStoredTheme('unknown')).toBe('system');
    expect(parseStoredTheme(null)).toBe('system');
    expect(parseStoredTheme(undefined)).toBe('system');
  });
});
