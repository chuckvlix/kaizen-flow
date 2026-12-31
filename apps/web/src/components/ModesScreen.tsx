import { useState } from 'preact/hooks';
import type { KaizenClient } from '../core/client';
import type { BlockTemplateDto, DayModeDto, ModesViewDto } from '../core/types';
import {
  BLOCK_COLORS,
  blockColorClass,
  blockSwatchHex,
  formatMinute,
  formatWeekdays,
  parseTimeInput,
  weekdayShortLabels,
} from '../format';
import { t, type Locale } from '../i18n';
import { ModalDialog } from './ModalDialog';

export interface ModesScreenProps {
  client: KaizenClient;
  locale: Locale;
  view: ModesViewDto | null;
  errorText: string;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}

export function ModesScreen({
  client,
  locale,
  view,
  errorText,
  onRefresh,
  onError,
}: ModesScreenProps) {
  const [selectedMode, setSelectedMode] = useState<DayModeDto | null>(null);
  const [showAddMode, setShowAddMode] = useState(false);
  const [modeName, setModeName] = useState('');
  const [modeShutdown, setModeShutdown] = useState('19:00');
  const [modeWeekdays, setModeWeekdays] = useState<number[]>([]);
  const [confirmDeleteMode, setConfirmDeleteMode] = useState(false);

  const [slotTplId, setSlotTplId] = useState('');
  const [slotStart, setSlotStart] = useState('09:00');
  const [slotEnd, setSlotEnd] = useState('10:00');

  const [tplTitle, setTplTitle] = useState('');
  const [tplAreaId, setTplAreaId] = useState('');
  const [tplIsRest, setTplIsRest] = useState(false);
  const [tplColor, setTplColor] = useState('obsidian');
  const [editingTpl, setEditingTpl] = useState<BlockTemplateDto | null>(null);

  const [newHabitTitle, setNewHabitTitle] = useState('');
  const [newHabitDays, setNewHabitDays] = useState('5');
  const [draggedHabitId, setDraggedHabitId] = useState<string | null>(null);
  const [dragOverHabitId, setDragOverHabitId] = useState<string | null>(null);

  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!view) {
    return (
      <section class="stack">
        <h1 class="page-title">{t(locale, 'modes.title')}</h1>
        <div class="card-dashed">{errorText || '…'}</div>
      </section>
    );
  }

  const activeAreaId = tplAreaId || view.areas[0]?.id || '';
  const activeSlotTpl = slotTplId || view.templates[0]?.id || '';
  const liveSelectedMode = selectedMode
    ? view.modes.find((m) => m.id === selectedMode.id) ?? null
    : null;
  const weekdaysLabels = weekdayShortLabels(locale);

  const runAction = async (work: () => Promise<unknown>, closeFn?: () => void) => {
    setBusy(true);
    setDialogError('');
    try {
      await work();
      await onRefresh();
      closeFn?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setDialogError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  };

  const toggleWeekday = (day: number) => {
    setModeWeekdays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  };

  const openMode = (m: DayModeDto) => {
    setSelectedMode(m);
    setModeName(m.name);
    setModeShutdown(formatMinute(m.shutdownMinute));
    setModeWeekdays([...m.weekdays]);
    setConfirmDeleteMode(false);
    setDialogError('');
  };

  const reorderHabit = (idx: number, delta: number) => {
    const src = view.habits[idx];
    const dst = view.habits[idx + delta];
    if (!src || !dst) return;
    void runAction(() => client.reorderHabits(src.id, dst.id));
  };

  return (
    <section class="stack">
      <header class="page-header">
        <h1 class="page-title">{t(locale, 'modes.title')}</h1>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          onClick={() => {
            setModeName('');
            setModeShutdown('19:00');
            setModeWeekdays([]);
            setDialogError('');
            setShowAddMode(true);
          }}
        >
          + {t(locale, 'modes.newModeBtn')}
        </button>
      </header>

      {errorText && <div role="alert" class="error-box">{errorText}</div>}

      {/* Day Modes */}
      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'modes.dayModesTitle')}</h2>
          <span class="badge mono">
            {view.modes.length === 1
              ? t(locale, 'modes.modeCountOne', { count: 1 })
              : t(locale, 'modes.modeCountMany', { count: view.modes.length })}
          </span>
        </div>
        <ul class="list-clean">
          {view.modes.map((m) => (
            <li key={m.id}>
              <button type="button" class="block-card" onClick={() => openMode(m)}>
                <div class="row-between">
                  <strong>
                    {m.name} {m.isDefault ? '· Default' : ''}
                  </strong>
                  <span class="mono text-xs text-secondary">
                    {t(locale, 'switchMode.shutdownAt', { time: formatMinute(m.shutdownMinute) })}
                  </span>
                </div>
                <span class="text-xs text-secondary">
                  {m.blocks.length === 1
                    ? t(locale, 'modes.modeSummaryOne', {
                        days: formatWeekdays(m.weekdays, locale),
                        count: 1,
                      })
                    : t(locale, 'modes.modeSummaryMany', {
                        days: formatWeekdays(m.weekdays, locale),
                        count: m.blocks.length,
                      })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Time Blocks Catalog */}
      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'templates.title')}</h2>
          <span class="badge mono">
            {view.templates.length === 1
              ? t(locale, 'templates.countOne', { count: 1 })
              : t(locale, 'templates.countMany', { count: view.templates.length })}
          </span>
        </div>

        <ul class="list-clean">
          {view.templates.map((tpl) => (
            <li key={tpl.id} class={`block-card ${blockColorClass(tpl.color)} ${tpl.isRest ? 'is-rest' : ''}`}>
              <div class="row-between">
                <div>
                  <strong>{tpl.title}</strong>
                  <div class="text-xs block-meta">
                    {tpl.areaName}
                    {tpl.isRest ? ' · Rest' : ''}
                    {' · '}
                    {tpl.usedSlotCount === 1
                      ? t(locale, 'templates.usedOne', { count: 1 })
                      : t(locale, 'templates.usedMany', { count: tpl.usedSlotCount })}
                  </div>
                </div>
                <div class="row-wrap">
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    onClick={() => {
                      setEditingTpl(tpl);
                      setTplTitle(tpl.title);
                      setTplAreaId(tpl.areaId);
                      setTplIsRest(tpl.isRest);
                      setTplColor(tpl.color);
                      setDialogError('');
                    }}
                  >
                    {t(locale, 'goals.editBtn')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm text-signal"
                    aria-label={t(locale, 'templates.deleteAria', { title: tpl.title })}
                    onClick={() => void runAction(() => client.deleteBlockTemplate(tpl.id))}
                  >
                    ×
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>

        <form
          class="card-subtle stack-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (!tplTitle.trim()) return;
            void runAction(async () => {
              await client.createBlockTemplate({
                title: tplTitle,
                areaId: activeAreaId,
                isRest: tplIsRest,
                color: tplColor,
              });
              setTplTitle('');
            });
          }}
        >
          <strong class="text-sm">{t(locale, 'templates.addHeading')}</strong>
          <div class="grid-2">
            <input
              aria-label={t(locale, 'templates.titleAria')}
              class="field-input"
              placeholder={t(locale, 'templates.titlePlaceholder')}
              value={tplTitle}
              onInput={(e) => setTplTitle((e.currentTarget as HTMLInputElement).value)}
            />
            <select
              aria-label={t(locale, 'templates.areaAria')}
              class="field-select"
              value={activeAreaId}
              onChange={(e) => setTplAreaId((e.currentTarget as HTMLSelectElement).value)}
            >
              {view.areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div class="row-wrap">
            <div class="segmented">
              <button type="button" aria-pressed={!tplIsRest} onClick={() => setTplIsRest(false)}>
                {t(locale, 'templates.typeProductive')}
              </button>
              <button type="button" aria-pressed={tplIsRest} onClick={() => setTplIsRest(true)}>
                {t(locale, 'templates.typeRest')}
              </button>
            </div>
          </div>
          <div class="swatch-grid">
            {BLOCK_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                class="swatch-btn"
                aria-pressed={tplColor === c}
                onClick={() => setTplColor(c)}
              >
                <span class="swatch-dot" style={{ background: blockSwatchHex(c) }} />
                {t(locale, `color.${c}` as 'color.default')}
              </button>
            ))}
          </div>
          <div>
            <button type="submit" class="btn btn-secondary btn-sm" disabled={busy}>
              {t(locale, 'templates.addBtn')}
            </button>
          </div>
        </form>
      </div>

      {/* Daily Habits Manager */}
      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'modes.habitsTitle')}</h2>
          <span class="badge mono">{t(locale, 'modes.habitsActive', { count: view.habits.length })}</span>
        </div>
        <ol class="list-clean">
          {view.habits.map((h, idx) => (
            <li
              key={h.id}
              draggable
              class={`habit-row draggable-card ${draggedHabitId === h.id ? 'is-dragging' : ''} ${dragOverHabitId === h.id ? 'is-drag-over' : ''}`}
              onDragStart={(e) => {
                setDraggedHabitId(h.id);
                e.dataTransfer?.setData('text/plain', h.id);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverHabitId(h.id);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const src = draggedHabitId ?? e.dataTransfer?.getData('text/plain') ?? '';
                setDraggedHabitId(null);
                setDragOverHabitId(null);
                if (src && src !== h.id) {
                  void runAction(() => client.reorderHabits(src, h.id));
                }
              }}
              onDragEnd={() => {
                setDraggedHabitId(null);
                setDragOverHabitId(null);
              }}
            >
              <div>
                <strong>{h.title}</strong>
                <div class="text-xs text-secondary">
                  {h.weeklyTargetDays === 1
                    ? t(locale, 'modes.habitTargetOne', { count: 1 })
                    : t(locale, 'modes.habitTargetMany', { count: h.weeklyTargetDays })}
                </div>
              </div>
              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  disabled={busy || idx === 0}
                  aria-label={t(locale, 'modes.moveHabitUpAria', { title: h.title })}
                  onClick={() => reorderHabit(idx, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  disabled={busy || idx === view.habits.length - 1}
                  aria-label={t(locale, 'modes.moveHabitDownAria', { title: h.title })}
                  onClick={() => reorderHabit(idx, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm text-signal"
                  aria-label={t(locale, 'modes.archiveHabitAria', { title: h.title })}
                  onClick={() => void runAction(() => client.archiveHabit(h.id))}
                >
                  ×
                </button>
              </div>
            </li>
          ))}
        </ol>
        <form
          class="row-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newHabitTitle.trim()) return;
            void runAction(async () => {
              await client.createHabit({
                title: newHabitTitle,
                weeklyTargetDays: Number(newHabitDays) || 5,
              });
              setNewHabitTitle('');
            });
          }}
        >
          <input
            aria-label={t(locale, 'modes.newHabitAria')}
            class="field-input"
            style={{ flex: 1, minWidth: 'min(100%, 180px)' }}
            placeholder={t(locale, 'modes.newHabitPlaceholder')}
            value={newHabitTitle}
            onInput={(e) => setNewHabitTitle((e.currentTarget as HTMLInputElement).value)}
          />
          <select
            aria-label={t(locale, 'modes.habitTargetAria')}
            class="field-select"
            style={{ flex: '0 1 130px', minWidth: '110px' }}
            value={newHabitDays}
            onChange={(e) => setNewHabitDays((e.currentTarget as HTMLSelectElement).value)}
          >
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <option key={d} value={String(d)}>
                {t(locale, `modes.daysPerWeek${d}` as 'modes.daysPerWeek1')}
              </option>
            ))}
          </select>
          <button type="submit" class="btn btn-secondary" disabled={busy}>
            {t(locale, 'modes.addHabit')}
          </button>
        </form>
      </div>

      {/* Add Mode Dialog */}
      <ModalDialog
        open={showAddMode}
        title={t(locale, 'addMode.title')}
        onClose={() => setShowAddMode(false)}
        footer={
          <>
            <button type="button" class="btn btn-secondary" onClick={() => setShowAddMode(false)}>
              {t(locale, 'common.cancel')}
            </button>
            <button type="submit" form="add-mode-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'common.save')}
            </button>
          </>
        }
      >
        <form
          id="add-mode-form"
          class="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const shut = parseTimeInput(modeShutdown);
            if (shut === null || shut >= 1440) {
              setDialogError('Use HH:MM before 24:00.');
              return;
            }
            void runAction(
              async () => {
                await client.createDayMode({
                  name: modeName,
                  shutdownMinute: shut,
                  weekdays: modeWeekdays,
                });
              },
              () => setShowAddMode(false),
            );
          }}
        >
          <div class="field">
            <label class="field-label" for="am-name">{t(locale, 'modeDetail.modeNameLabel')}</label>
            <input
              id="am-name"
              class="field-input"
              required
              placeholder={t(locale, 'addMode.namePlaceholder')}
              value={modeName}
              onInput={(e) => setModeName((e.currentTarget as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <label class="field-label" for="am-shutdown">{t(locale, 'addMode.shutdownTime')}</label>
            <input
              id="am-shutdown"
              type="time"
              class="field-input"
              value={modeShutdown}
              onInput={(e) => setModeShutdown((e.currentTarget as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <span class="field-label">{t(locale, 'modeDetail.defaultWeekdays')}</span>
            <div class="row-wrap">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <button
                  key={d}
                  type="button"
                  class="swatch-btn"
                  aria-pressed={modeWeekdays.includes(d)}
                  onClick={() => toggleWeekday(d)}
                >
                  {weekdaysLabels[d]}
                </button>
              ))}
            </div>
          </div>
          {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
        </form>
      </ModalDialog>

      {/* Mode Detail Dialog */}
      <ModalDialog
        open={liveSelectedMode !== null}
        title={liveSelectedMode?.name ?? ''}
        onClose={() => setSelectedMode(null)}
        footer={
          <>
            {liveSelectedMode && view.modes.length > 1 && (
              <button
                type="button"
                class="btn btn-danger btn-sm"
                style={{ marginRight: 'auto' }}
                onClick={() => setConfirmDeleteMode(true)}
              >
                {t(locale, 'modeDetail.deleteMode')}
              </button>
            )}
            <button type="button" class="btn btn-secondary" onClick={() => setSelectedMode(null)}>
              {t(locale, 'common.back')}
            </button>
            <button type="submit" form="edit-mode-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'modeDetail.saveSettings')}
            </button>
          </>
        }
      >
        {liveSelectedMode && (
          <div class="stack">
            <form
              id="edit-mode-form"
              class="stack-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const shut = parseTimeInput(modeShutdown);
                if (shut === null || shut >= 1440) {
                  setDialogError('Use HH:MM before 24:00.');
                  return;
                }
                void runAction(() =>
                  client.updateDayMode(liveSelectedMode.id, {
                    name: modeName,
                    shutdownMinute: shut,
                    weekdays: modeWeekdays,
                  }),
                );
              }}
            >
              <div class="grid-2">
                <input
                  aria-label={t(locale, 'modeDetail.modeNameAria')}
                  class="field-input"
                  value={modeName}
                  onInput={(e) => setModeName((e.currentTarget as HTMLInputElement).value)}
                />
                <input
                  type="time"
                  aria-label={t(locale, 'modeDetail.shutdownTimeAria')}
                  class="field-input"
                  value={modeShutdown}
                  onInput={(e) => setModeShutdown((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
              <div class="row-wrap">
                {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                  <button
                    key={d}
                    type="button"
                    class="swatch-btn"
                    aria-pressed={modeWeekdays.includes(d)}
                    onClick={() => toggleWeekday(d)}
                  >
                    {weekdaysLabels[d]}
                  </button>
                ))}
              </div>
            </form>

            <div class="stack-sm">
              <strong class="text-sm">{t(locale, 'modeDetail.templateBlocks')}</strong>
              {liveSelectedMode.blocks.length === 0 ? (
                <p class="text-xs text-secondary">{t(locale, 'modeDetail.emptyTemplates')}</p>
              ) : (
                <ul class="list-clean">
                  {liveSelectedMode.blocks.map((mb) => (
                    <li key={mb.id} class={`block-card ${blockColorClass(mb.color)}`}>
                      <div class="row-between">
                        <span>
                          <strong>{mb.title}</strong>
                          <span class="mono text-xs block-meta">
                            {' '}
                            {formatMinute(mb.startMinute)}–{formatMinute(mb.endMinute)}
                          </span>
                        </span>
                        <div class="row-wrap">
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm"
                            aria-label={`Shift ${mb.title} earlier`}
                            onClick={() => {
                              const next = client.computeDragMove({
                                blocks: liveSelectedMode.blocks.map((x) => ({
                                  id: x.id,
                                  title: x.title,
                                  startMinute: x.startMinute,
                                  endMinute: x.endMinute,
                                })),
                                blockId: mb.id,
                                origStart: mb.startMinute,
                                origEnd: mb.endMinute,
                                deltaMinutes: -15,
                              });
                              void runAction(() =>
                                client.updateModeBlockTime(mb.id, next.startMinute, next.endMinute),
                              );
                            }}
                          >
                            −15m
                          </button>
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm"
                            aria-label={`Shift ${mb.title} later`}
                            onClick={() => {
                              const next = client.computeDragMove({
                                blocks: liveSelectedMode.blocks.map((x) => ({
                                  id: x.id,
                                  title: x.title,
                                  startMinute: x.startMinute,
                                  endMinute: x.endMinute,
                                })),
                                blockId: mb.id,
                                origStart: mb.startMinute,
                                origEnd: mb.endMinute,
                                deltaMinutes: 15,
                              });
                              void runAction(() =>
                                client.updateModeBlockTime(mb.id, next.startMinute, next.endMinute),
                              );
                            }}
                          >
                            +15m
                          </button>
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm text-signal"
                            aria-label={t(locale, 'common.deleteItem', { title: mb.title })}
                            onClick={() => void runAction(() => client.deleteModeBlock(mb.id))}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {view.templates.length > 0 && (
                <form
                  class="stack-sm card-subtle"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const s = parseTimeInput(slotStart);
                    const end = parseTimeInput(slotEnd);
                    if (s === null || end === null) return;
                    void runAction(() =>
                      client.addModeBlock({
                        modeId: liveSelectedMode.id,
                        templateId: activeSlotTpl,
                        startMinute: s,
                        endMinute: end,
                      }),
                    );
                  }}
                >
                  <select
                    aria-label={t(locale, 'modeDetail.tmplSelectAria')}
                    class="field-select"
                    value={activeSlotTpl}
                    onChange={(e) => setSlotTplId((e.currentTarget as HTMLSelectElement).value)}
                  >
                    {view.templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.title}
                      </option>
                    ))}
                  </select>
                  <div class="grid-2">
                    <input
                      type="time"
                      aria-label={t(locale, 'modeDetail.tmplStartAria')}
                      class="field-input"
                      value={slotStart}
                      onInput={(e) => setSlotStart((e.currentTarget as HTMLInputElement).value)}
                    />
                    <input
                      type="time"
                      aria-label={t(locale, 'modeDetail.tmplEndAria')}
                      class="field-input"
                      value={slotEnd}
                      onInput={(e) => setSlotEnd((e.currentTarget as HTMLInputElement).value)}
                    />
                  </div>
                  <button type="submit" class="btn btn-secondary btn-sm" disabled={busy}>
                    {t(locale, 'modeDetail.addBlockBtn')}
                  </button>
                </form>
              )}
            </div>
            {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
          </div>
        )}
      </ModalDialog>

      {/* Delete Mode Confirm */}
      <ModalDialog
        open={confirmDeleteMode && liveSelectedMode !== null}
        title={t(locale, 'modeDetail.deleteConfirmTitle')}
        onClose={() => setConfirmDeleteMode(false)}
        footer={
          <>
            <button
              type="button"
              class="btn btn-secondary"
              autoFocus
              onClick={() => setConfirmDeleteMode(false)}
            >
              {t(locale, 'common.cancel')}
            </button>
            <button
              type="button"
              class="btn btn-danger"
              disabled={busy}
              onClick={() =>
                liveSelectedMode &&
                void runAction(
                  () => client.deleteDayMode(liveSelectedMode.id),
                  () => {
                    setConfirmDeleteMode(false);
                    setSelectedMode(null);
                  },
                )
              }
            >
              {t(locale, 'modeDetail.confirmDelete')}
            </button>
          </>
        }
      >
        <p class="text-sm">
          {t(locale, 'modeDetail.deleteConfirmMsg', { name: liveSelectedMode?.name ?? '' })}
        </p>
      </ModalDialog>

      {/* Edit Template Dialog */}
      <ModalDialog
        open={editingTpl !== null}
        title={t(locale, 'templates.editTitle')}
        onClose={() => setEditingTpl(null)}
        footer={
          <>
            <button type="button" class="btn btn-secondary" onClick={() => setEditingTpl(null)}>
              {t(locale, 'common.cancel')}
            </button>
            <button type="submit" form="edit-tpl-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'common.save')}
            </button>
          </>
        }
      >
        <form
          id="edit-tpl-form"
          class="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!editingTpl) return;
            void runAction(
              () =>
                client.updateBlockTemplate(editingTpl.id, {
                  title: tplTitle,
                  areaId: tplAreaId,
                  isRest: tplIsRest,
                  color: tplColor,
                }),
              () => setEditingTpl(null),
            );
          }}
        >
          <input
            aria-label={t(locale, 'templates.titleAria')}
            class="field-input"
            required
            value={tplTitle}
            onInput={(e) => setTplTitle((e.currentTarget as HTMLInputElement).value)}
          />
          <select
            aria-label={t(locale, 'templates.areaAria')}
            class="field-select"
            value={tplAreaId}
            onChange={(e) => setTplAreaId((e.currentTarget as HTMLSelectElement).value)}
          >
            {view.areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <div class="swatch-grid">
            {BLOCK_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                class="swatch-btn"
                aria-pressed={tplColor === c}
                onClick={() => setTplColor(c)}
              >
                <span class="swatch-dot" style={{ background: blockSwatchHex(c) }} />
                {t(locale, `color.${c}` as 'color.default')}
              </button>
            ))}
          </div>
          <p class="text-xs text-secondary">{t(locale, 'templates.editFooter')}</p>
          {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
        </form>
      </ModalDialog>
    </section>
  );
}
