import { useState } from 'preact/hooks';
import type { KaizenClient } from '../core/client';
import type { GoalAreaDto, GoalWithProgressDto, GoalsViewDto } from '../core/types';
import { formatMinutesCompact } from '../format';
import { t, type Locale } from '../i18n';
import { ModalDialog } from './ModalDialog';

export interface GoalsScreenProps {
  client: KaizenClient;
  locale: Locale;
  view: GoalsViewDto | null;
  errorText: string;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}

export function GoalsScreen({
  client,
  locale,
  view,
  errorText,
  onRefresh,
  onError,
}: GoalsScreenProps) {
  const [newAreaName, setNewAreaName] = useState('');
  const [editingArea, setEditingArea] = useState<GoalAreaDto | null>(null);
  const [editAreaName, setEditAreaName] = useState('');

  const [showGoalForm, setShowGoalForm] = useState(false);
  const [editingGoal, setEditingGoal] = useState<GoalWithProgressDto | null>(null);
  const [title, setTitle] = useState('');
  const [areaId, setAreaId] = useState('');
  const [unit, setUnit] = useState<'minutes' | 'sessions'>('minutes');
  const [target, setTarget] = useState('180');
  const [targetDate, setTargetDate] = useState('');
  const [confirmDeleteGoal, setConfirmDeleteGoal] = useState(false);

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!view) {
    return (
      <section class="stack">
        <h1 class="page-title">{t(locale, 'goals.title')}</h1>
        <div class="card-dashed">{errorText || '…'}</div>
      </section>
    );
  }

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

  const openNewGoal = () => {
    setEditingGoal(null);
    setTitle('');
    setAreaId(view.areas[0]?.id ?? '');
    setUnit('minutes');
    setTarget('180');
    setTargetDate('');
    setConfirmDeleteGoal(false);
    setDialogError('');
    setShowGoalForm(true);
  };

  const openEditGoal = (g: GoalWithProgressDto) => {
    setEditingGoal(g);
    setTitle(g.title);
    setAreaId(g.areaId);
    setUnit(g.targetUnit);
    setTarget(String(g.weeklyTarget));
    setTargetDate(g.targetDate ?? '');
    setConfirmDeleteGoal(false);
    setDialogError('');
    setShowGoalForm(true);
  };

  const submitGoal = async (e: Event) => {
    e.preventDefault();
    const payload = {
      title,
      areaId,
      targetUnit: unit,
      weeklyTarget: Number(target) || 1,
      targetDate: targetDate.trim() || null,
    };
    await runAction(async () => {
      if (editingGoal) {
        await client.updateGoal(editingGoal.id, payload);
      } else {
        await client.createGoal(payload);
      }
    }, () => setShowGoalForm(false));
  };

  const reorderByIndex = (idx: number, delta: number) => {
    const src = view.activeGoals[idx];
    const dst = view.activeGoals[idx + delta];
    if (!src || !dst) return;
    void runAction(() => client.reorderGoals(src.id, dst.id));
  };

  return (
    <section class="stack">
      <header class="page-header">
        <div>
          <h1 class="page-title">{t(locale, 'goals.weeklyFocus')}</h1>
          <p class="page-subtitle">
            {t(locale, 'goals.weekSubtitle', { week: view.weekStartKey })}
          </p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" onClick={openNewGoal}>
          + {t(locale, 'goals.newGoalBtn')}
        </button>
      </header>

      {errorText && <div role="alert" class="error-box">{errorText}</div>}

      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'goals.title')}</h2>
          <span class="badge mono">
            {view.activeGoals.length === 1
              ? t(locale, 'goals.countOne', { count: 1 })
              : t(locale, 'goals.countMany', { count: view.activeGoals.length })}
          </span>
        </div>

        {view.activeGoals.length === 0 ? (
          <div class="card-dashed stack-sm">
            <strong>{t(locale, 'goals.emptyTitle')}</strong>
            <p class="text-sm">{t(locale, 'goals.emptyMsg')}</p>
            <div>
              <button type="button" class="btn btn-primary btn-sm" onClick={openNewGoal}>
                {t(locale, 'goals.createGoal')}
              </button>
            </div>
          </div>
        ) : (
          <ol class="list-clean">
            {view.activeGoals.map((g, idx) => {
              const pct = Math.round(g.weeklyRatio * 100);
              const measure =
                g.targetUnit === 'minutes'
                  ? `${formatMinutesCompact(g.weeklyEarned)} / ${formatMinutesCompact(g.weeklyTarget)}`
                  : `${g.weeklyEarned} / ${g.weeklyTarget}`;
              return (
                <li
                  key={g.id}
                  draggable
                  class={`card-subtle stack-sm draggable-card ${draggedId === g.id ? 'is-dragging' : ''} ${dragOverId === g.id ? 'is-drag-over' : ''}`}
                  onDragStart={(e) => {
                    setDraggedId(g.id);
                    e.dataTransfer?.setData('text/plain', g.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverId(g.id);
                  }}
                  onDragLeave={() => setDragOverId((cur) => (cur === g.id ? null : cur))}
                  onDrop={(e) => {
                    e.preventDefault();
                    const srcId = draggedId ?? e.dataTransfer?.getData('text/plain') ?? '';
                    setDraggedId(null);
                    setDragOverId(null);
                    if (srcId && srcId !== g.id) {
                      void runAction(() => client.reorderGoals(srcId, g.id));
                    }
                  }}
                  onDragEnd={() => {
                    setDraggedId(null);
                    setDragOverId(null);
                  }}
                >
                  <div class="row-between">
                    <div>
                      <strong>{g.title}</strong>
                      <div class="row-wrap text-xs text-secondary">
                        <span>{g.area}</span>
                        <span class="mono">· {measure} ({pct}%)</span>
                        {g.targetDate && (
                          <span>· {t(locale, 'today.dueShort', { date: g.targetDate })}</span>
                        )}
                      </div>
                    </div>
                    <div class="row-wrap">
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm"
                        disabled={busy || idx === 0}
                        aria-label={t(locale, 'goals.moveUpAria', { title: g.title })}
                        onClick={() => reorderByIndex(idx, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm"
                        disabled={busy || idx === view.activeGoals.length - 1}
                        aria-label={t(locale, 'goals.moveDownAria', { title: g.title })}
                        onClick={() => reorderByIndex(idx, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        class="btn btn-secondary btn-sm"
                        aria-label={t(locale, 'goals.editAria', { title: g.title })}
                        onClick={() => openEditGoal(g)}
                      >
                        {t(locale, 'goals.editBtn')}
                      </button>
                    </div>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {view.completedGoals.length > 0 && (
        <div class="card">
          <h2 class="card-title">{t(locale, 'goals.completedTitle')}</h2>
          <ul class="list-clean">
            {view.completedGoals.map((g) => (
              <li key={g.id} class="card-subtle row-between">
                <div>
                  <strong>{g.title}</strong>
                  <p class="text-xs text-secondary mono">
                    {g.area} · {formatMinutesCompact(g.lifetimeMinutes)} · {g.lifetimeSessions}
                  </p>
                </div>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  onClick={() => openEditGoal(g)}
                >
                  {t(locale, 'goals.editBtn')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Areas Card */}
      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'areas.title')}</h2>
          <span class="badge mono">
            {view.areas.length === 1
              ? t(locale, 'areas.countOne', { count: 1 })
              : t(locale, 'areas.countMany', { count: view.areas.length })}
          </span>
        </div>
        <ul class="list-clean">
          {view.areas.map((a) => (
            <li key={a.id} class="habit-row">
              <div>
                <strong>{a.name}</strong>
                <span class="text-xs text-secondary">
                  {' '}
                  ·{' '}
                  {a.goalCount === 1
                    ? t(locale, 'areas.goalCountOne', { count: 1 })
                    : t(locale, 'areas.goalCountMany', { count: a.goalCount })}
                </span>
              </div>
              <div class="row-wrap">
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  aria-label={t(locale, 'areas.editAria', { name: a.name })}
                  onClick={() => {
                    setEditingArea(a);
                    setEditAreaName(a.name);
                    setDialogError('');
                  }}
                >
                  {t(locale, 'goals.editBtn')}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm text-signal"
                  disabled={busy}
                  aria-label={t(locale, 'areas.deleteAria', { name: a.name })}
                  onClick={() => void runAction(() => client.deleteGoalArea(a.id))}
                >
                  ×
                </button>
              </div>
            </li>
          ))}
        </ul>
        <form
          class="row-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newAreaName.trim()) return;
            void runAction(async () => {
              await client.createGoalArea(newAreaName);
              setNewAreaName('');
            });
          }}
        >
          <label class="visually-hidden" for="new-area-input">{t(locale, 'areas.newAria')}</label>
          <input
            id="new-area-input"
            class="field-input"
            style={{ flex: 1, minWidth: 'min(100%, 180px)' }}
            placeholder={t(locale, 'areas.newPlaceholder')}
            value={newAreaName}
            onInput={(e) => setNewAreaName((e.currentTarget as HTMLInputElement).value)}
          />
          <button type="submit" class="btn btn-secondary" disabled={busy}>
            {t(locale, 'areas.addBtn')}
          </button>
        </form>
      </div>

      {/* Goal Form Dialog */}
      <ModalDialog
        open={showGoalForm}
        title={editingGoal ? t(locale, 'goalForm.editTitle') : t(locale, 'goalForm.newTitle')}
        onClose={() => setShowGoalForm(false)}
        footer={
          <>
            {editingGoal && (
              <button
                type="button"
                class="btn btn-danger btn-sm"
                style={{ marginRight: 'auto' }}
                onClick={() => setConfirmDeleteGoal(true)}
              >
                {t(locale, 'goalForm.delete')}
              </button>
            )}
            <button type="button" class="btn btn-secondary" onClick={() => setShowGoalForm(false)}>
              {t(locale, 'common.cancel')}
            </button>
            <button type="submit" form="goal-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'common.save')}
            </button>
          </>
        }
      >
        <form id="goal-form" class="stack" onSubmit={submitGoal}>
          <div class="field">
            <label class="field-label" for="gf-title">{t(locale, 'goalForm.titleAria')}</label>
            <input
              id="gf-title"
              class="field-input"
              required
              placeholder={t(locale, 'goalForm.titlePlaceholder')}
              value={title}
              onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <label class="field-label" for="gf-area">{t(locale, 'goalForm.area')}</label>
            <select
              id="gf-area"
              class="field-select"
              value={areaId}
              onChange={(e) => setAreaId((e.currentTarget as HTMLSelectElement).value)}
            >
              {view.areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div class="grid-2">
            <div class="field">
              <label class="field-label" for="gf-unit">{t(locale, 'goalForm.weeklyMeasure')}</label>
              <select
                id="gf-unit"
                class="field-select"
                value={unit}
                onChange={(e) =>
                  setUnit((e.currentTarget as HTMLSelectElement).value as 'minutes' | 'sessions')
                }
              >
                <option value="minutes">{t(locale, 'goalForm.minutes')}</option>
                <option value="sessions">{t(locale, 'goalForm.sessions')}</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="gf-target">
                {unit === 'minutes' ? t(locale, 'goalForm.weeklyMinutes') : t(locale, 'goalForm.weeklySessions')}
              </label>
              <input
                id="gf-target"
                type="number"
                min={1}
                max={unit === 'minutes' ? 10080 : 7}
                class="field-input"
                value={target}
                onInput={(e) => setTarget((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="gf-date">{t(locale, 'goalForm.targetDateLabel')}</label>
            <div class="row">
              <input
                id="gf-date"
                type="date"
                class="field-input"
                style={{ flex: 1 }}
                value={targetDate}
                onInput={(e) => setTargetDate((e.currentTarget as HTMLInputElement).value)}
              />
              {targetDate && (
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  onClick={() => setTargetDate('')}
                >
                  {t(locale, 'goalForm.clearDate')}
                </button>
              )}
            </div>
            <span class="field-hint">{t(locale, 'goalForm.targetDateHelp')}</span>
          </div>
          {editingGoal && (
            <div class="row-wrap">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    () => client.setGoalCompleted(editingGoal.id, editingGoal.completedAt === null),
                    () => setShowGoalForm(false),
                  )
                }
              >
                {editingGoal.completedAt === null
                  ? t(locale, 'goalForm.markCompleted')
                  : t(locale, 'goalForm.reopenGoal')}
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() =>
                  void runAction(() => client.archiveGoal(editingGoal.id), () =>
                    setShowGoalForm(false),
                  )
                }
              >
                {t(locale, 'goalForm.archive')}
              </button>
            </div>
          )}
          {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
        </form>
      </ModalDialog>

      {/* Delete Goal Confirmation Dialog */}
      <ModalDialog
        open={confirmDeleteGoal && editingGoal !== null}
        title={t(locale, 'goalForm.deleteConfirmTitle')}
        onClose={() => setConfirmDeleteGoal(false)}
        footer={
          <>
            <button
              type="button"
              class="btn btn-secondary"
              autoFocus
              onClick={() => setConfirmDeleteGoal(false)}
            >
              {t(locale, 'common.cancel')}
            </button>
            <button
              type="button"
              class="btn btn-danger"
              disabled={busy}
              onClick={() =>
                editingGoal &&
                void runAction(
                  () => client.deleteGoal(editingGoal.id),
                  () => {
                    setConfirmDeleteGoal(false);
                    setShowGoalForm(false);
                  },
                )
              }
            >
              {t(locale, 'goalForm.confirmDelete')}
            </button>
          </>
        }
      >
        <p class="text-sm">
          {t(locale, 'goalForm.deleteConfirmMsg', { title: editingGoal?.title ?? '' })}
        </p>
      </ModalDialog>

      {/* Rename Area Dialog */}
      <ModalDialog
        open={editingArea !== null}
        title={t(locale, 'areas.editTitle')}
        onClose={() => setEditingArea(null)}
        footer={
          <>
            <button type="button" class="btn btn-secondary" onClick={() => setEditingArea(null)}>
              {t(locale, 'common.cancel')}
            </button>
            <button type="submit" form="edit-area-form" class="btn btn-primary" disabled={busy}>
              {t(locale, 'common.save')}
            </button>
          </>
        }
      >
        <form
          id="edit-area-form"
          class="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (!editingArea) return;
            void runAction(
              () => client.updateGoalArea(editingArea.id, editAreaName),
              () => setEditingArea(null),
            );
          }}
        >
          <div class="field">
            <label class="field-label" for="ea-name">{t(locale, 'areas.nameAria')}</label>
            <input
              id="ea-name"
              class="field-input"
              required
              value={editAreaName}
              onInput={(e) => setEditAreaName((e.currentTarget as HTMLInputElement).value)}
            />
          </div>
          {dialogError && <div role="alert" class="error-box">{dialogError}</div>}
        </form>
      </ModalDialog>
    </section>
  );
}
