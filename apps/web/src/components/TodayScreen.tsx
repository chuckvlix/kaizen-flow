import { useState } from 'preact/hooks';
import type { KaizenClient } from '../core/client';
import type { DayBlockDto, TodayViewDto } from '../core/types';
import {
  BLOCK_COLORS,
  FRICTION_TAGS,
  blockColorClass,
  blockSwatchHex,
  categoryLabel,
  formatDateHeading,
  formatMinute,
  frictionLabel,
  parseTimeInput,
} from '../format';
import { t, type Locale } from '../i18n';
import { ModalDialog } from './ModalDialog';

export interface TodayScreenProps {
  client: KaizenClient;
  locale: Locale;
  view: TodayViewDto | null;
  errorText: string;
  onPrevDay: () => void;
  onNextDay: () => void;
  onResetDay: () => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}

export function TodayScreen({
  client,
  locale,
  view,
  errorText,
  onPrevDay,
  onNextDay,
  onResetDay,
  onRefresh,
  onError,
}: TodayScreenProps) {
  const [selectedBlock, setSelectedBlock] = useState<DayBlockDto | null>(null);
  const [actionType, setActionType] = useState('done');
  const [actualMinutes, setActualMinutes] = useState('');
  const [startText, setStartText] = useState('09:00');
  const [endText, setEndText] = useState('10:00');
  const [targetDate, setTargetDate] = useState('');
  const [selectedGoalId, setSelectedGoalId] = useState('');
  const [frictionTag, setFrictionTag] = useState('');
  const [frictionNote, setFrictionNote] = useState('');

  const [showAddBlock, setShowAddBlock] = useState(false);
  const [addTitle, setAddTitle] = useState('');
  const [addCat, setAddCat] = useState('deep_work');
  const [addColor, setAddColor] = useState('obsidian');
  const [addStart, setAddStart] = useState('09:00');
  const [addEnd, setAddEnd] = useState('10:00');
  const [addGoalId, setAddGoalId] = useState('');
  const [confirmOvertime, setConfirmOvertime] = useState(false);

  const [showShutdown, setShowShutdown] = useState(false);
  const [showSwitchMode, setShowSwitchMode] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!view) {
    return (
      <section class="stack">
        <h1 class="page-title">{t(locale, 'today.title')}</h1>
        <div class="card-dashed">{errorText || '…'}</div>
      </section>
    );
  }

  const openBlock = (b: DayBlockDto) => {
    setSelectedBlock(b);
    setActionType(b.status === 'planned' ? 'done' : b.status);
    setActualMinutes(String(b.actualMinutes > 0 ? b.actualMinutes : Math.max(0, b.endMinute - b.startMinute)));
    setStartText(formatMinute(b.startMinute));
    setEndText(formatMinute(b.endMinute));
    setTargetDate(view.tomorrowKey);
    setSelectedGoalId(b.goalId ?? '');
    setFrictionTag(b.frictionTag ?? '');
    setFrictionNote(b.frictionNote);
    setDialogError('');
  };

  const runAction = async (work: () => Promise<void>, closeFn?: () => void) => {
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

  const submitBlockAction = async (e: Event) => {
    e.preventDefault();
    if (!selectedBlock) return;
    await runAction(async () => {
      if (actionType === 'reschedule') {
        const s = parseTimeInput(startText);
        const end = parseTimeInput(endText);
        if (s === null || end === null) {
          throw new Error('Use HH:MM format (e.g. 09:00).');
        }
        await client.rescheduleBlockTime({
          blockId: selectedBlock.id,
          startMinute: s,
          endMinute: end,
          frictionTag: frictionTag || null,
          frictionNote,
        });
      } else if (actionType === 'move') {
        await client.moveBlockToDate({
          blockId: selectedBlock.id,
          targetDateKey: targetDate,
          frictionTag: frictionTag || null,
          frictionNote,
        });
      } else {
        await client.updateBlockStatus({
          blockId: selectedBlock.id,
          status: actionType,
          actualMinutes:
            actionType === 'done' || actionType === 'partial' ? Number(actualMinutes) || 0 : 0,
          frictionTag: frictionTag || null,
          frictionNote,
          goalId: selectedGoalId || null,
        });
      }
    }, () => setSelectedBlock(null));
  };

  const saveNewBlock = async (isOvertime: boolean) => {
    const s = parseTimeInput(addStart);
    const end = parseTimeInput(addEnd);
    if (s === null || end === null) {
      setDialogError('Use HH:MM format (e.g. 09:00).');
      return;
    }
    await runAction(async () => {
      await client.addAdHocBlock({
        dateKey: view.dateKey,
        title: addTitle,
        category: addCat,
        color: addColor,
        startMinute: s,
        endMinute: end,
        goalId: addGoalId || null,
        isOvertime,
      });
      setAddTitle('');
      setConfirmOvertime(false);
    }, () => setShowAddBlock(false));
  };

  const handleAddBlockSubmit = (e: Event) => {
    e.preventDefault();
    const needsOvertime =
      addCat !== 'rest' &&
      (view.isShutdownClosed || (view.isToday && view.currentMinute >= view.instance.shutdownMinute));
    if (needsOvertime) {
      setConfirmOvertime(true);
      return;
    }
    void saveNewBlock(false);
  };

  const blockCountLabel =
    view.blocks.length === 1
      ? t(locale, 'today.blockCountOne', { count: 1 })
      : t(locale, 'today.blockCountMany', { count: view.blocks.length });

  return (
    <section class="stack">
      <header class="page-header">
        <div>
          <h1 class="page-title">{formatDateHeading(view.dateKey, locale)}</h1>
          <p class="page-subtitle mono">
            {view.isToday ? `${t(locale, 'today.nowTelemetry', { time: formatMinute(view.currentMinute) })} · ` : ''}
            {t(locale, 'today.shutdownTelemetry', { time: formatMinute(view.instance.shutdownMinute) })}
            {view.instance.modeName ? ` · ${view.instance.modeName}` : ''}
          </p>
        </div>
        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            aria-label={t(locale, 'today.prevDayAria')}
            onClick={onPrevDay}
          >
            ←
          </button>
          <button type="button" class="btn btn-secondary btn-sm" onClick={onResetDay}>
            {t(locale, 'common.today')}
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            aria-label={t(locale, 'today.nextDayAria')}
            onClick={onNextDay}
          >
            →
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            onClick={() => setShowSwitchMode(true)}
          >
            {view.instance.modeName || t(locale, 'nav.modes')}
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            aria-label={t(locale, 'today.addBlockAria')}
            onClick={() => {
              setDialogError('');
              setShowAddBlock(true);
            }}
          >
            + {t(locale, 'today.addBlockBtn')}
          </button>
        </div>
      </header>

      {errorText && (
        <div role="alert" class="error-box">
          {errorText}
        </div>
      )}

      {view.isShutdownClosed ? (
        <div class="card-subtle row-between">
          <span class="text-sm">{t(locale, 'today.closedBanner')}</span>
          <span class="badge mono">{formatMinute(view.instance.shutdownMinute)}</span>
        </div>
      ) : (
        view.isShutdownActive && (
          <div class="card-signal">
            <h2 class="card-title text-signal">
              {t(locale, 'today.shutdownTitle', { time: formatMinute(view.instance.shutdownMinute) })}
            </h2>
            <p class="text-sm">
              {view.pendingProductiveBlocks.length === 0
                ? t(locale, 'today.shutdownAllDone')
                : view.pendingProductiveBlocks.length === 1
                  ? t(locale, 'today.shutdownPendingOne', { count: 1 })
                  : t(locale, 'today.shutdownPendingMany', {
                      count: view.pendingProductiveBlocks.length,
                    })}
            </p>
            <div>
              <button type="button" class="btn btn-primary btn-sm" onClick={() => setShowShutdown(true)}>
                {t(locale, 'today.reviewCloseDay')}
              </button>
            </div>
          </div>
        )
      )}

      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'today.scheduleTitle')}</h2>
          <span class="badge mono">{blockCountLabel}</span>
        </div>
        {view.blocks.length === 0 ? (
          <div class="card-dashed">
            <p><strong>{t(locale, 'today.emptyBlocksTitle')}</strong></p>
            <p class="text-sm">{t(locale, 'today.emptyBlocksMsg')}</p>
          </div>
        ) : (
          <ul class="list-clean">
            {view.blocks.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  class={`block-card ${blockColorClass(b.color)} ${b.category === 'rest' ? 'is-rest' : ''} is-${b.status}`}
                  onClick={() => openBlock(b)}
                >
                  <div class="row-between">
                    <strong>{b.title}</strong>
                    <span class="mono text-xs block-meta">
                      {formatMinute(b.startMinute)}–{formatMinute(b.endMinute)}
                    </span>
                  </div>
                  <div class="row-wrap text-xs block-meta">
                    <span>{b.areaName}</span>
                    <span>· {b.status}</span>
                    {b.goalTitle && <span>· {b.goalTitle}</span>}
                    {b.goalTargetDate && (
                      <span>· {t(locale, 'today.dueShort', { date: b.goalTargetDate })}</span>
                    )}
                    {b.isOvertime && (
                      <span class="badge badge-signal">{t(locale, 'today.overtimeBadge')}</span>
                    )}
                    {b.frictionTag && (
                      <span>
                        · {t(locale, 'today.frictionBadge', { label: frictionLabel(b.frictionTag, locale) })}
                      </span>
                    )}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'today.weeklyPulse')}</h2>
          <span class="text-xs text-secondary mono">
            {t(locale, 'today.overtimeWeekly', {
              count: view.overtimeWeeklyCount,
              minutes: view.overtimeWeeklyMinutes,
            })}
          </span>
        </div>
        <div class="grid-2">
          <div class="card-subtle stack-sm">
            <span class="text-xs text-secondary">{t(locale, 'kaizen.goalAdherence')}</span>
            <strong class="mono">{Math.round(view.overallGoalRatio * 100)}%</strong>
            <div class="progress-track">
              <div class="progress-fill" style={{ width: `${Math.round(view.overallGoalRatio * 100)}%` }} />
            </div>
          </div>
          <div class="card-subtle stack-sm">
            <span class="text-xs text-secondary">{t(locale, 'kaizen.habitConsistency')}</span>
            <strong class="mono">{Math.round(view.overallHabitRatio * 100)}%</strong>
            <div class="progress-track">
              <div class="progress-fill" style={{ width: `${Math.round(view.overallHabitRatio * 100)}%` }} />
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'today.dailyHabits')}</h2>
          <span class="badge mono">
            {t(locale, 'today.habitRate', { percent: Math.round(view.overallHabitRatio * 100) })}
          </span>
        </div>
        {view.habits.length === 0 ? (
          <p class="text-sm text-secondary">{t(locale, 'today.noHabits')}</p>
        ) : (
          <div class="stack-sm">
            {view.habits.map((h) => {
              const id = `today-habit-${h.habitId}`;
              return (
                <div key={h.habitId} class="habit-row">
                  <label for={id} class="row" style={{ flex: 1, cursor: 'pointer' }}>
                    <input
                      id={id}
                      type="checkbox"
                      class="habit-check"
                      checked={h.doneToday}
                      onChange={() =>
                        void runAction(() =>
                          client.toggleHabitLog(h.habitId, view.dateKey, !h.doneToday),
                        )
                      }
                    />
                    <span>{h.title}</span>
                  </label>
                  <span class="mono text-xs text-secondary">
                    {t(locale, 'today.habitCount', { done: h.completedDays, total: h.targetDays })}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Block Action Dialog */}
      <ModalDialog
        open={selectedBlock !== null}
        title={selectedBlock?.title ?? ''}
        onClose={() => setSelectedBlock(null)}
        footer={
          <>
            <button type="button" class="btn btn-secondary" onClick={() => setSelectedBlock(null)}>
              {t(locale, 'common.cancel')}
            </button>
            <button type="submit" form="block-action-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'common.save')}
            </button>
          </>
        }
      >
        {selectedBlock && (
          <form id="block-action-form" class="stack" onSubmit={submitBlockAction}>
            <div class="field">
              <label class="field-label" for="ba-action">
                {t(locale, 'block.action')}
              </label>
              <select
                id="ba-action"
                class="field-select"
                value={actionType}
                onChange={(e) => setActionType((e.currentTarget as HTMLSelectElement).value)}
              >
                <option value="done">{t(locale, 'block.optDone')}</option>
                <option value="partial">{t(locale, 'block.optPartial')}</option>
                <option value="reschedule">{t(locale, 'block.optReschedule')}</option>
                <option value="move">{t(locale, 'block.optMove')}</option>
                <option value="skipped">{t(locale, 'block.optSkip')}</option>
                <option value="planned">{t(locale, 'block.optPlanned')}</option>
              </select>
            </div>

            {(actionType === 'done' || actionType === 'partial') && (
              <div class="field">
                <label class="field-label" for="ba-actual">
                  {t(locale, 'block.actualMinutes')}
                </label>
                <input
                  id="ba-actual"
                  type="number"
                  min={actionType === 'partial' ? 1 : 0}
                  max={1440}
                  class="field-input"
                  value={actualMinutes}
                  onInput={(e) => setActualMinutes((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
            )}

            {actionType === 'reschedule' && (
              <div class="grid-2">
                <div class="field">
                  <label class="field-label" for="ba-start">{t(locale, 'block.startLabel')}</label>
                  <input
                    id="ba-start"
                    type="time"
                    class="field-input"
                    value={startText}
                    onInput={(e) => setStartText((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
                <div class="field">
                  <label class="field-label" for="ba-end">{t(locale, 'block.endLabel')}</label>
                  <input
                    id="ba-end"
                    type="time"
                    class="field-input"
                    value={endText}
                    onInput={(e) => setEndText((e.currentTarget as HTMLInputElement).value)}
                  />
                </div>
              </div>
            )}

            {actionType === 'move' && (
              <div class="field">
                <label class="field-label" for="ba-target">{t(locale, 'block.targetDate')}</label>
                <input
                  id="ba-target"
                  type="date"
                  class="field-input"
                  value={targetDate}
                  onInput={(e) => setTargetDate((e.currentTarget as HTMLInputElement).value)}
                />
              </div>
            )}

            {(actionType === 'done' || actionType === 'partial' || actionType === 'planned') && (
              <div class="field">
                <label class="field-label" for="ba-goal">{t(locale, 'block.goalLabel')}</label>
                <select
                  id="ba-goal"
                  class="field-select"
                  value={selectedGoalId}
                  onChange={(e) => setSelectedGoalId((e.currentTarget as HTMLSelectElement).value)}
                >
                  <option value="">{t(locale, 'block.noGoal')}</option>
                  {view.activeGoals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div class="field">
              <label class="field-label" for="ba-friction">{t(locale, 'block.frictionOptional')}</label>
              <select
                id="ba-friction"
                class="field-select"
                value={frictionTag}
                onChange={(e) => setFrictionTag((e.currentTarget as HTMLSelectElement).value)}
              >
                <option value="">{t(locale, 'friction.none')}</option>
                {FRICTION_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {frictionLabel(tag, locale)}
                  </option>
                ))}
              </select>
            </div>

            <div class="field">
              <label class="field-label" for="ba-note">{t(locale, 'block.frictionNoteAria')}</label>
              <textarea
                id="ba-note"
                class="field-textarea"
                placeholder={t(locale, 'block.frictionNotePlaceholder')}
                value={frictionNote}
                onInput={(e) => setFrictionNote((e.currentTarget as HTMLTextAreaElement).value)}
              />
            </div>

            {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
          </form>
        )}
      </ModalDialog>

      {/* Add Ad-hoc Block Dialog */}
      <ModalDialog
        open={showAddBlock}
        title={t(locale, 'addBlock.title')}
        onClose={() => setShowAddBlock(false)}
        footer={
          <>
            <button type="button" class="btn btn-secondary" onClick={() => setShowAddBlock(false)}>
              {t(locale, 'common.cancel')}
            </button>
            <button type="submit" form="add-block-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'common.save')}
            </button>
          </>
        }
      >
        <form id="add-block-form" class="stack" onSubmit={handleAddBlockSubmit}>
          <div class="field">
            <label class="field-label" for="ab-title">{t(locale, 'addBlock.titleAria')}</label>
            <input
              id="ab-title"
              class="field-input"
              required
              placeholder={t(locale, 'addBlock.titlePlaceholder')}
              value={addTitle}
              onInput={(e) => setAddTitle((e.currentTarget as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <label class="field-label" for="ab-cat">{t(locale, 'addBlock.category')}</label>
            <select
              id="ab-cat"
              class="field-select"
              value={addCat}
              onChange={(e) => setAddCat((e.currentTarget as HTMLSelectElement).value)}
            >
              {['deep_work', 'study', 'exercise', 'rest', 'custom'].map((c) => (
                <option key={c} value={c}>
                  {categoryLabel(c, locale)}
                </option>
              ))}
            </select>
          </div>
          <div class="grid-2">
            <div class="field">
              <label class="field-label" for="ab-start">{t(locale, 'block.startLabel')}</label>
              <input
                id="ab-start"
                type="time"
                class="field-input"
                value={addStart}
                onInput={(e) => setAddStart((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
            <div class="field">
              <label class="field-label" for="ab-end">{t(locale, 'block.endLabel')}</label>
              <input
                id="ab-end"
                type="time"
                class="field-input"
                value={addEnd}
                onInput={(e) => setAddEnd((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="ab-goal">{t(locale, 'addBlock.goalOptional')}</label>
            <select
              id="ab-goal"
              class="field-select"
              value={addGoalId}
              onChange={(e) => setAddGoalId((e.currentTarget as HTMLSelectElement).value)}
            >
              <option value="">{t(locale, 'block.noGoal')}</option>
              {view.activeGoals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <span class="field-label">{t(locale, 'color.label')}</span>
            <div class="swatch-grid">
              {BLOCK_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  class="swatch-btn"
                  aria-pressed={addColor === c}
                  onClick={() => setAddColor(c)}
                >
                  <span class="swatch-dot" style={{ background: blockSwatchHex(c) }} />
                  {t(locale, `color.${c}` as 'color.default')}
                </button>
              ))}
            </div>
          </div>
          {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
        </form>
      </ModalDialog>

      {/* Overtime Confirmation Dialog */}
      <ModalDialog
        open={confirmOvertime}
        title={t(locale, 'addBlock.alertTitle')}
        onClose={() => setConfirmOvertime(false)}
        footer={
          <>
            <button
              type="button"
              class="btn btn-secondary"
              autoFocus
              onClick={() => setConfirmOvertime(false)}
            >
              {t(locale, 'addBlock.keepResting')}
            </button>
            <button
              type="button"
              class="btn btn-danger"
              disabled={busy}
              onClick={() => void saveNewBlock(true)}
            >
              {t(locale, 'addBlock.confirmOvertime')}
            </button>
          </>
        }
      >
        <p class="text-sm">
          {t(locale, 'addBlock.alertMessage', { time: formatMinute(view.instance.shutdownMinute) })}
        </p>
      </ModalDialog>

      {/* Guided Shutdown Dialog */}
      <ModalDialog
        open={showShutdown}
        title={t(locale, 'shutdown.title')}
        onClose={() => setShowShutdown(false)}
        footer={
          <>
            <button type="button" class="btn btn-secondary" onClick={() => setShowShutdown(false)}>
              {t(locale, 'common.cancel')}
            </button>
            <button
              type="button"
              class="btn btn-primary"
              disabled={busy}
              onClick={() =>
                void runAction(() => client.completeDayShutdown(view.dateKey), () =>
                  setShowShutdown(false),
                )
              }
            >
              {t(locale, 'shutdown.closeDayAria')}
            </button>
          </>
        }
      >
        {view.pendingProductiveBlocks.length === 0 ? (
          <p class="text-sm">{t(locale, 'shutdown.allClear')}</p>
        ) : (
          <ul class="list-clean">
            {view.pendingProductiveBlocks.map((b) => (
              <li key={b.id} class="card-subtle stack-sm">
                <div class="row-between">
                  <strong>{b.title}</strong>
                  <span class="mono text-xs">{formatMinute(b.startMinute)}–{formatMinute(b.endMinute)}</span>
                </div>
                <div class="row-wrap">
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        client.moveBlockToDate({
                          blockId: b.id,
                          targetDateKey: view.tomorrowKey,
                        }),
                      )
                    }
                  >
                    {t(locale, 'shutdown.moveTomorrow')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        client.updateBlockStatus({ blockId: b.id, status: 'skipped' }),
                      )
                    }
                  >
                    {t(locale, 'shutdown.release')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p class="text-xs text-secondary">{t(locale, 'shutdown.footer')}</p>
      </ModalDialog>

      {/* Switch Day Mode Dialog */}
      <ModalDialog
        open={showSwitchMode}
        title={t(locale, 'switchMode.title')}
        onClose={() => setShowSwitchMode(false)}
      >
        <ul class="list-clean">
          {view.modes.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                class="block-card"
                disabled={busy}
                onClick={() =>
                  void runAction(() => client.switchDayMode(view.dateKey, m.id), () =>
                    setShowSwitchMode(false),
                  )
                }
              >
                <div class="row-between">
                  <strong>{m.name}</strong>
                  <span class="mono text-xs text-secondary">
                    {t(locale, 'switchMode.shutdownAt', { time: formatMinute(m.shutdownMinute) })}
                  </span>
                </div>
              </button>
            </li>
          ))}
        </ul>
        <p class="text-xs text-secondary">{t(locale, 'switchMode.footer')}</p>
      </ModalDialog>
    </section>
  );
}
