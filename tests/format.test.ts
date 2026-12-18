import { describe, expect, test } from 'bun:test';
import {
  areaLabel,
  categoryLabel,
  formatBlockStatusLabel,
  formatGoalTargetLabel,
  formatWeekdaysLabel,
  frictionLabel,
} from '../src/features/shared/format.ts';

describe('localized formatting helpers', () => {
  test('formats categories, areas, statuses, weekdays, and friction tags in English and Spanish', () => {
    expect(categoryLabel('deep_work', 'en')).toBe('Deep Work');
    expect(categoryLabel('deep_work', 'es')).toBe('Enfoque profundo');

    expect(areaLabel('study', 'en')).toBe('Study');
    expect(areaLabel('study', 'es-ES')).toBe('Estudio');

    expect(frictionLabel('unexpected_errand', 'en')).toBe('Errand / Emergency');
    expect(frictionLabel('unexpected_errand', 'es')).toBe('Trámite o imprevisto');

    expect(formatBlockStatusLabel('moved', 0, '2026-12-17', 'en')).toBe('Moved → 2026-12-17');
    expect(formatBlockStatusLabel('moved', 0, '2026-12-17', 'es')).toBe('Movido → 2026-12-17');
    expect(formatBlockStatusLabel('partial', 35, null, 'es')).toBe('Parcial · 35m');

    expect(formatWeekdaysLabel([1, 2, 3, 4, 5], 'en')).toBe('Mon–Fri');
    expect(formatWeekdaysLabel([1, 2, 3, 4, 5], 'es')).toBe('Lun–Vie');

    expect(formatGoalTargetLabel('sessions', 4, 'en')).toBe('4 sess');
    expect(formatGoalTargetLabel('sessions', 4, 'es')).toBe('4 ses.');
  });
});
