import type { Sources } from '../../../app.contract.d.ts';
import {
  BlockOverlapError,
  LastModeError,
  TemplateInUseError,
  addModeBlock,
  archiveHabit,
  countModeBlocksByTemplate,
  createBlockTemplate,
  createDayMode,
  createHabit,
  deleteBlockTemplate,
  deleteDayMode,
  deleteModeBlock,
  listAllModeBlocks,
  listBlockTemplates,
  listDayModes,
  listGoalAreas,
  listHabits,
  reorderHabits,
  updateBlockTemplate,
  updateDayMode,
  updateHabit,
  updateModeBlockTime,
} from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import { formatMinute } from '../../domain/dates.ts';
import { normalizeBlockColor } from '../../domain/types.ts';
import { getStoredSession } from '../../supabase/auth.ts';
import {
  categoryLabel,
  formatOverlapMessage,
  formatWeekdaysLabel,
  isSpanishLocale,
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
  | 'removeDayMode'
  | 'createBlockTemplateItem'
  | 'editBlockTemplateItem'
  | 'removeBlockTemplateItem'
  | 'createModeBlock'
  | 'editModeBlock'
  | 'removeModeBlock'
  | 'createHabitItem'
  | 'editHabitItem'
  | 'removeHabitItem'
  | 'reorderHabitItem'
> = {
  loadModesView: async ([locale, _nowMs], store, storage) => {
    if (!getStoredSession(store)) {
      return { modes: [], templates: [], areas: [], habits: [] };
    }
    try {
      return await useDb(storage, async (db) => {
        const [modes, allBlocks, templates, tplCounts, areas, habits] = await Promise.all([
          listDayModes(db),
          listAllModeBlocks(db),
          listBlockTemplates(db),
          countModeBlocksByTemplate(db),
          listGoalAreas(db),
          listHabits(db),
        ]);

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
                  color: b.color,
                  areaLabel,
                  isRest,
                  startMinute: b.start_minute,
                  endMinute: b.end_minute,
                  startText: formatMinute(b.start_minute),
                  endText: formatMinute(b.end_minute),
                  timeRange: `${formatMinute(b.start_minute)} – ${formatMinute(b.end_minute)}`,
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
              color: tpl.color,
              isRest: tpl.is_rest,
              usageCount,
              canDelete: usageCount === 0,
            };
          }),
          areas: areas.map((a) => ({
            id: a.id,
            name: a.name,
          })),
          habits: (() => {
            const activeHabits = habits.filter((h) => !h.archived);
            return activeHabits.map((h, idx) => ({
              id: h.id,
              title: h.title,
              weeklyTargetDays: h.weekly_target_days,
              prevId: idx > 0 ? activeHabits[idx - 1].id : '',
              nextId: idx < activeHabits.length - 1 ? activeHabits[idx + 1].id : '',
            }));
          })(),
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return { modes: [], templates: [], areas: [], habits: [] };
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

  removeDayMode: async ([modeId, locale, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    try {
      await useDb(storage, (db) => deleteDayMode(db, modeId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      if (err instanceof LastModeError) {
        return {
          ok: false,
          error: es
            ? 'No se puede eliminar el último modo de día activo.'
            : err.message,
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : (es ? 'No se pudo eliminar el modo.' : 'Could not delete mode.'),
      };
    }
  },

  createBlockTemplateItem: async ([title, areaId, isRest, rawColor, locale, nowMs], store, storage) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return {
        ok: false,
        error: es ? 'Ingrese un título para el bloque de tiempo.' : 'Enter a time block title.',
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
            color: normalizeBlockColor(rawColor),
            goalId: null,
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
        error: err instanceof Error ? err.message : (es ? 'No se pudo crear el bloque de tiempo.' : 'Could not create time block.'),
      };
    }
  },

  editBlockTemplateItem: async ([templateId, title, areaId, isRest, rawColor, locale, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      return {
        ok: false,
        error: es ? 'Ingrese un título para el bloque de tiempo.' : 'Enter a time block title.',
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
            color: normalizeBlockColor(rawColor),
            goalId: null,
          },
          nowMs,
        ),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : (es ? 'No se pudo actualizar el bloque de tiempo.' : 'Could not update time block.'),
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
            ? `No se puede eliminar este bloque de tiempo porque está en uso en ${err.blockCount} ${err.blockCount === 1 ? 'bloque' : 'bloques'} de modo.`
            : `Cannot delete this time block because ${err.blockCount} day mode ${err.blockCount === 1 ? 'block still uses' : 'blocks still use'} it.`,
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : (es ? 'No se pudo eliminar el bloque de tiempo.' : 'Could not delete time block.'),
      };
    }
  },

  createModeBlock: async (
    [modeId, templateId, startText, endText, locale, nowMs],
    store,
    storage,
  ) => {
    const session = getStoredSession(store);
    if (!session) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
    const cleanTemplateId = templateId.trim();
    if (!cleanTemplateId) {
      return {
        ok: false,
        error: es ? 'Seleccione un bloque de tiempo del catálogo.' : 'Choose a time block from the catalog.',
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
            templateId: cleanTemplateId,
            title: '',
            category: 'custom',
            startMinute,
            endMinute,
            goalId: null,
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
    [modeBlockId, startText, endText, locale, nowMs],
    store,
    storage,
  ) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    const es = isSpanishLocale(locale);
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
        updateModeBlockTime(db, modeBlockId, startMinute, endMinute, nowMs),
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

  reorderHabitItem: async ([sourceHabitId, targetHabitId, nowMs], store, storage) => {
    if (!getStoredSession(store)) return { ok: false, error: 'Sign in required.' };
    try {
      await useDb(storage, (db) => reorderHabits(db, sourceHabitId, targetHabitId, nowMs));
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Could not reorder habits.' };
    }
  },
};
