import { describe, expect, test } from 'bun:test';
import {
  areaLabel,
  categoryLabel,
  formatBlockStatusLabel,
  formatGoalDeadlineBadge,
  formatGoalTargetLabel,
  formatLifetimeEffortLabel,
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

  test('formats SMART goal deadline badges and lifetime effort labels', () => {
    expect(formatGoalDeadlineBadge('2026-12-30', '2026-12-26', null, 'en')).toEqual({
      label: 'Due Dec 30, 2026 (4d left)',
      isOverdue: false,
      isOnTime: true,
    });
    expect(formatGoalDeadlineBadge('2026-12-24', '2026-12-26', null, 'es').isOverdue).toBe(true);
    expect(formatGoalDeadlineBadge('2026-12-30', '2026-12-26', '2026-12-28', 'en').isOnTime).toBe(true);
    expect(formatGoalDeadlineBadge('2026-12-25', '2026-12-26', '2026-12-28', 'es').isOverdue).toBe(true);
    expect(formatLifetimeEffortLabel(150, 1, 'en')).toBe('Total: 2h 30m · 1 session');
    expect(formatLifetimeEffortLabel(90, 3, 'es')).toBe('Total: 1h 30m · 3 sesiones');
  });
});
