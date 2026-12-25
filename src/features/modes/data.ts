import type { Sources } from '../../../app.contract.d.ts';
import {
  BlockOverlapError,
  TemplateInUseError,
  addModeBlock,
  archiveHabit,
  countModeBlocksByTemplate,
  createBlockTemplate,
  createDayMode,
  createHabit,
  deleteBlockTemplate,
  deleteModeBlock,
  listAllModeBlocks,
  listBlockTemplates,
  listDayModes,
  listGoalAreas,
  listGoals,
  listHabits,
  updateBlockTemplate,
  updateDayMode,
  updateHabit,
  updateModeBlock,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { formatMinute } from '../../domain/dates.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import {
  categoryLabel,
  formatOverlapMessage,
  formatWeekdaysLabel,
  isSpanishLocale,
  normalizeCategory,
  parseTimeText,
} from '../shared/format.ts';

function parseWeekdaysCsv(csv: string): number[] {
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
}

export const modesSources: Pick<
  Sources,
  | 'loadModesView'
  | 'createMode'
  | 'saveModeEdit'
  | 'createBlockTemplateItem'
  | 'editBlockTemplateItem'
  | 'removeBlockTemplateItem'
  | 'createModeBlock'
  | 'editModeBlock'
  | 'removeModeBlock'
  | 'createHabitItem'
  | 'editHabitItem'
  | 'removeHabitItem'
> = {
  loadModesView: async ([locale, _nowMs], store, storage) => {
    if (!getStoredSession(store)) {
      return { modes: [], templates: [], areas: [], habits: [], goals: [] };
    }
    try {
      return await useDb(storage, async (db) => {
        const [modes, allBlocks, templates, tplCounts, areas, habits, goals] = await Promise.all([
          listDayModes(db),
          listAllModeBlocks(db),
          listBlockTemplates(db),
          countModeBlocksByTemplate(db),
          listGoalAreas(db),
          listHabits(db),
          listGoals(db),
        ]);

        const goalTitleById = new Map(goals.map((g) => [g.id, g.title]));
        const areaNameById = new Map(areas.map((a) => [a.id, a.name]));
        const tplById = new Map(templates.map((tpl) => [tpl.id, tpl]));

        return {
          modes: modes.map((m) => {
            const blocks = allBlocks.filter((b) => b.mode_id === m.id);
            return {
              id: m.id,
              name: m.name,
              shutdownMinute: m.shutdown_minute,
              shutdownLabel: formatMinute(m.shutdown_minute),
              weekdaysCsv: m.weekdays.join(','),
              weekdaysLabel: formatWeekdaysLabel(m.weekdays, locale),
              sun: m.weekdays.includes(0),
              mon: m.weekdays.includes(1),
              tue: m.weekdays.includes(2),
              wed: m.weekdays.includes(3),
              thu: m.weekdays.includes(4),
              fri: m.weekdays.includes(5),
              sat: m.weekdays.includes(6),
              blocks: blocks.map((b) => {
                const tpl = b.template_id ? tplById.get(b.template_id) : undefined;
                const isRest = tpl ? tpl.is_rest : b.category === 'rest';
                const areaLabel = isRest
                  ? categoryLabel('rest', locale)
                  : tpl
                    ? (areaNameById.get(tpl.area_id) ?? categoryLabel(b.category, locale))
                    : categoryLabel(b.category, locale);
                return {
                  id: b.id,
                  templateId: b.template_id ?? '',
                  title: b.title,
                  category: b.category,
                  categoryLabel: categoryLabel(b.category, locale),
                  areaLabel,
                  isRest,
                  startMinute: b.start_minute,
                  endMinute: b.end_minute,
                  startText: formatMinute(b.start_minute),
                  endText: formatMinute(b.end_minute),
                  timeRange: `${formatMinute(b.start_minute)} – ${formatMinute(b.end_minute)}`,
                  goalId: b.goal_id ?? '',
                  goalTitle: b.goal_id ? (goalTitleById.get(b.goal_id) ?? '') : '',
                };
              }),
            };
          }),
          templates: templates.map((tpl) => {
            const usageCount = tplCounts.get(tpl.id) ?? 0;
            return {
              id: tpl.id,
              title: tpl.title,
              areaId: tpl.area_id,
              areaName: areaNameById.get(tpl.area_id) ?? '',
              isRest: tpl.is_rest,
              goalId: tpl.goal_id ?? '',
              goalTitle: tpl.goal_id ? (goalTitleById.get(tpl.goal_id) ?? '') : '',
              usageCount,
              canDelete: usageCount === 0,
            };
          }),
          areas: areas.map((a) => ({
            id: a.id,
            name: a.name,
          })),
          habits: habits
            .filter((h) => !h.archived)
            .map((h) => ({
              id: h.id,
              title: h.title,
              weeklyTargetDays: h.weekly_target_days,
            })),
          goals: goals
            .filter((g) => !g.archived)
            .map((g) => ({
              id: g.id,
              title: g.title,
            })),
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return { modes: [], templates: [], areas: [], habits: [], goals: [] };
      }
      throw err;
    }
  },

  createMode: async ([name, shutdownText, weekdaysCsv, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanName = name.trim();
    if (!cleanName) return { ok: false, error: 'Enter a mode name.' };
    const shutdownMinute = parseTimeText(shutdownText);
    if (shutdownMinute === null || shutdownMinute >= 1440) {
      return { ok: false, error: 'Use HH:MM format for shutdown time, like 18:30.' };
    }
    await useDb(storage, (db) =>
      createDayMode(
        db,
        {
          name: cleanName,
          shutdownMinute,
          weekdays: parseWeekdaysCsv(weekdaysCsv),
        },
        nowMs,
        undefined,
        session.user.id,
      ),
    );
    return { ok: true, error: '' };
  },

  saveModeEdit: async ([modeId, name, shutdownText, weekdaysCsv, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const cleanName = name.trim();
    if (!cleanName) return { ok: false, error: 'Enter a mode name.' };
    const shutdownMinute = parseTimeText(shutdownText);
    if (shutdownMinute === null || shutdownMinute >= 1440) {
      return { ok: false, error: 'Use HH:MM format for shutdown time, like 18:30.' };
    }
    await useDb(storage, (db) =>
      updateDayMode(
        db,
        modeId,
        {
          name: cleanName,
          shutdownMinute,
          weekdays: parseWeekdaysCsv(weekdaysCsv),
        },
        nowMs,
      ),
    );
    return { ok: true, error: '' };
  },

  createBlockTemplateItem: async ([title, areaId, isRest, goalId, locale, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return {
        ok: false,
        error: es ? 'Ingrese un título para la actividad.' : 'Enter an activity title.',
      };
    }
    if (!areaId.trim()) {
      return {
        ok: false,
        error: es ? 'Seleccione un área.' : 'Choose an area.',
      };
    }
    try {
      await useDb(storage, (db) =>
        createBlockTemplate(
          db,
          {
            title: cleanTitle,
            areaId: areaId.trim(),
            isRest,
            goalId: goalId.trim() || null,
          },
          nowMs,
          undefined,
          session.user.id,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : (es ? 'No se pudo crear la actividad.' : 'Could not create activity.'),
      };
    }
  },

  editBlockTemplateItem: async ([templateId, title, areaId, isRest, goalId, locale, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return {
        ok: false,
        error: es ? 'Ingrese un título para la actividad.' : 'Enter an activity title.',
      };
    }
    if (!areaId.trim()) {
      return {
        ok: false,
        error: es ? 'Seleccione un área.' : 'Choose an area.',
      };
    }
    try {
      await useDb(storage, (db) =>
        updateBlockTemplate(
          db,
          templateId,
          {
            title: cleanTitle,
            areaId: areaId.trim(),
            isRest,
            goalId: goalId.trim() || null,
          },
          nowMs,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : (es ? 'No se pudo actualizar la actividad.' : 'Could not update activity.'),
      };
    }
  },

  removeBlockTemplateItem: async ([templateId, locale, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    try {
      await useDb(storage, (db) => deleteBlockTemplate(db, templateId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      if (err instanceof TemplateInUseError) {
        return {
          ok: false,
          error: es
            ? `No se puede eliminar esta actividad porque está en uso en ${err.blockCount} ${err.blockCount === 1 ? 'bloque' : 'bloques'} de modo.`
            : `Cannot delete this activity because ${err.blockCount} day mode ${err.blockCount === 1 ? 'block still uses' : 'blocks still use'} it.`,
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : (es ? 'No se pudo eliminar la actividad.' : 'Could not delete activity.'),
      };
    }
  },

  createModeBlock: async (
    [modeId, title, rawCategory, startText, endText, goalId, locale, nowMs],
    store,
    storage,
  ) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return {
        ok: false,
        error: es ? 'Ingrese un título para el bloque plantilla.' : 'Enter a template block title.',
      };
    }
    const startMinute = parseTimeText(startText);
    const endMinute = parseTimeText(endText);
    if (startMinute === null || endMinute === null) {
      return {
        ok: false,
        error: es ? 'Use formato HH:MM, por ejemplo 09:00.' : 'Use HH:MM format, for example 09:00.',
      };
    }
    if (endMinute <= startMinute) {
      return {
        ok: false,
        error: es ? 'La hora de fin debe ser posterior al inicio.' : 'End time must be after start time.',
      };
    }
    try {
      await useDb(storage, (db) =>
        addModeBlock(
          db,
          {
            modeId,
            title: cleanTitle,
            category: normalizeCategory(rawCategory),
            startMinute,
            endMinute,
            goalId: goalId.trim() || null,
          },
          nowMs,
          undefined,
          session.user.id,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      if (err instanceof BlockOverlapError) {
        return {
          ok: false,
          error: formatOverlapMessage(
            err.conflictTitle,
            err.conflictStartMinute,
            err.conflictEndMinute,
            locale,
          ),
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not add template block.',
      };
    }
  },

  editModeBlock: async (
    [modeBlockId, title, rawCategory, startText, endText, goalId, locale, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return {
        ok: false,
        error: es ? 'Ingrese un título para el bloque plantilla.' : 'Enter a template block title.',
      };
    }
    const startMinute = parseTimeText(startText);
    const endMinute = parseTimeText(endText);
    if (startMinute === null || endMinute === null) {
      return {
        ok: false,
        error: es ? 'Use formato HH:MM, por ejemplo 09:00.' : 'Use HH:MM format, for example 09:00.',
      };
    }
    if (endMinute <= startMinute) {
      return {
        ok: false,
        error: es ? 'La hora de fin debe ser posterior al inicio.' : 'End time must be after start time.',
      };
    }
    try {
      await useDb(storage, (db) =>
        updateModeBlock(
          db,
          modeBlockId,
          {
            title: cleanTitle,
            category: normalizeCategory(rawCategory),
            startMinute,
            endMinute,
            goalId: goalId.trim() || null,
          },
          nowMs,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      if (err instanceof BlockOverlapError) {
        return {
          ok: false,
          error: formatOverlapMessage(
            err.conflictTitle,
            err.conflictStartMinute,
            err.conflictEndMinute,
            locale,
          ),
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not update template block.',
      };
    }
  },

  removeModeBlock: async ([modeBlockId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) => deleteModeBlock(db, modeBlockId, nowMs));
    return { ok: true, error: '' };
  },

  createHabitItem: async ([title, weeklyTargetDays, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a habit title.' };
    const target = Math.max(1, Math.min(7, Math.round(weeklyTargetDays || 5)));
    await useDb(storage, (db) => createHabit(db, cleanTitle, target, nowMs, undefined, session.user.id));
    return { ok: true, error: '' };
  },

  editHabitItem: async ([habitId, title, weeklyTargetDays, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const cleanTitle = title.trim();
    if (!cleanTitle) return { ok: false, error: 'Enter a habit title.' };
    const target = Math.max(1, Math.min(7, Math.round(weeklyTargetDays || 5)));
    try {
      await useDb(storage, (db) => updateHabit(db, habitId, cleanTitle, target, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not update habit.' };
    }
  },

  removeHabitItem: async ([habitId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    await useDb(storage, (db) => archiveHabit(db, habitId, nowMs));
    return { ok: true, error: '' };
  },
};
