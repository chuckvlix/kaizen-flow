import { describe, expect, test } from 'bun:test';
import { getAllKeys, t } from './i18n';

describe('shared bilingual strings', () => {
  test('en.json and es.json have identical key sets', () => {
    const enKeys = getAllKeys('en');
    const esKeys = getAllKeys('es');
    expect(esKeys).toEqual(enKeys);
  });

  test('interpolates placeholders in both locales', () => {
    expect(t('en', 'today.blockCountMany', { count: 4 })).toBe('4 blocks');
    expect(t('es', 'today.blockCountMany', { count: 4 })).toBe('4 bloques');
  });

  test('returns fallback text cleanly when params are omitted', () => {
    expect(t('en', 'nav.today')).toBe('Today');
    expect(t('es', 'nav.settings')).toBe('Ajustes');
  });
});
