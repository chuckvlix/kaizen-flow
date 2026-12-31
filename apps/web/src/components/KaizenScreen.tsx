import { useEffect, useState } from 'preact/hooks';
import type { KaizenClient } from '../core/client';
import type { KaizenViewDto } from '../core/types';
import { formatMinutesCompact, frictionLabel } from '../format';
import { t, type Locale } from '../i18n';

export interface KaizenScreenProps {
  client: KaizenClient;
  locale: Locale;
  view: KaizenViewDto | null;
  windowWeeks: number;
  errorText: string;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onResetWeek: () => void;
  onPickWindow: (weeks: number) => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}

export function KaizenScreen({
  client,
  locale,
  view,
  windowWeeks,
  errorText,
  onPrevWeek,
  onNextWeek,
  onResetWeek,
  onPickWindow,
  onRefresh,
  onError,
}: KaizenScreenProps) {
  const [keepNote, setKeepNote] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [savedBanner, setSavedBanner] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setKeepNote(view?.review?.keepNote ?? '');
    setAdjustNote(view?.review?.adjustNote ?? '');
    setSavedBanner(false);
  }, [view?.weekStartKey, view?.review?.keepNote, view?.review?.adjustNote]);

  if (!view) {
    return (
      <section class="stack">
        <h1 class="page-title">{t(locale, 'kaizen.title')}</h1>
        <div class="card-dashed">{errorText || '…'}</div>
      </section>
    );
  }

  const pts = view.trend.points;
  const maxMinutes = Math.max(60, ...pts.map((p) => p.productiveMinutes));
  const chartW = 640;
  const chartH = 200;
  const padX = 28;
  const padY = 20;
  const innerW = chartW - padX * 2;
  const innerH = chartH - padY * 2;
  const stepX = pts.length > 1 ? innerW / (pts.length - 1) : innerW;
  const barW = Math.max(6, Math.min(28, innerW / Math.max(1, pts.length) * 0.52));

  const linePath = (ratioFn: (p: (typeof pts)[number]) => number) =>
    pts
      .map((p, idx) => {
        const x = padX + (pts.length > 1 ? idx * stepX : innerW / 2);
        const y = padY + innerH * (1 - Math.max(0, Math.min(1, ratioFn(p))));
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');

  const submitReview = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    try {
      await client.saveKaizenReview({
        weekStartKey: view.weekStartKey,
        keepNote,
        adjustNote,
      });
      await onRefresh();
      setSavedBanner(true);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="stack">
      <header class="page-header">
        <div>
          <h1 class="page-title">{t(locale, 'kaizen.title')}</h1>
          <p class="page-subtitle mono">
            {t(locale, 'kaizen.weekOf', { week: view.weekStartKey })}
          </p>
        </div>
        <div class="row">
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            aria-label={t(locale, 'kaizen.prevWeekAria')}
            onClick={onPrevWeek}
          >
            ←
          </button>
          <button type="button" class="btn btn-secondary btn-sm" onClick={onResetWeek}>
            {t(locale, 'common.thisWeek')}
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            aria-label={t(locale, 'kaizen.nextWeekAria')}
            onClick={onNextWeek}
          >
            →
          </button>
        </div>
      </header>

      {errorText && <div role="alert" class="error-box">{errorText}</div>}

      <div class="kpi-grid">
        <div class="card">
          <span class="text-xs text-secondary">{t(locale, 'kaizen.goalAdherence')}</span>
          <strong class="kpi-value">{Math.round(view.summary.overallGoalRatio * 100)}%</strong>
        </div>
        <div class="card">
          <span class="text-xs text-secondary">{t(locale, 'kaizen.habitConsistency')}</span>
          <strong class="kpi-value">{Math.round(view.summary.overallHabitRatio * 100)}%</strong>
        </div>
        <div class="card">
          <span class="text-xs text-secondary">{t(locale, 'kaizen.overtimeLoad')}</span>
          <strong class="kpi-value">
            {view.summary.overtimeBlocks} ({formatMinutesCompact(view.summary.overtimeMinutes)})
          </strong>
        </div>
      </div>

      {/* Multi-week Trend Chart */}
      <div class="card">
        <div class="row-between">
          <div>
            <h2 class="card-title">{t(locale, 'kaizen.trendTitle')}</h2>
            <p class="text-xs text-secondary">
              {t(locale, 'kaizen.trendSubtitle', {
                count: view.trend.windowWeeks,
                active: view.trend.activeWeeks,
              })}
            </p>
          </div>
          <div class="segmented" role="group" aria-label={t(locale, 'kaizen.trendTitle')}>
            {[4, 12, 24].map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={windowWeeks === w}
                onClick={() => onPickWindow(w)}
              >
                {t(locale, `kaizen.win${w}` as 'kaizen.win4')}
              </button>
            ))}
          </div>
        </div>

        <figure class="chart-figure">
          <svg
            class="chart-svg"
            viewBox={`0 0 ${chartW} ${chartH}`}
            role="img"
            aria-label={t(locale, 'kaizen.trendChartAria', { count: view.trend.windowWeeks })}
          >
            <title>{t(locale, 'kaizen.trendChartAria', { count: view.trend.windowWeeks })}</title>
            {[0, 0.5, 1].map((g) => {
              const y = padY + innerH * (1 - g);
              return (
                <line
                  key={g}
                  x1={padX}
                  x2={chartW - padX}
                  y1={y}
                  y2={y}
                  stroke="var(--chart-grid)"
                  stroke-width="1"
                />
              );
            })}
            {pts.map((p, idx) => {
              const x = padX + (pts.length > 1 ? idx * stepX : innerW / 2) - barW / 2;
              const h = (p.productiveMinutes / maxMinutes) * innerH;
              const y = padY + innerH - h;
              return (
                <rect
                  key={p.weekStartKey}
                  x={x}
                  y={y}
                  width={barW}
                  height={Math.max(0, h)}
                  rx={3}
                  fill="var(--chart-hours)"
                />
              );
            })}
            <path
              d={linePath((p) => p.habitConsistencyRatio)}
              fill="none"
              stroke="var(--chart-habits)"
              stroke-width="2"
              stroke-dasharray="4 3"
            />
            <path
              d={linePath((p) => p.blockCompletionRatio)}
              fill="none"
              stroke="var(--chart-blocks)"
              stroke-width="2.5"
            />
          </svg>
          <figcaption class="row-wrap text-xs text-secondary">
            <span class="mono">
              {t(locale, 'kaizen.trendLegendBlocks')}: {view.trend.avgBlockPercent}%
            </span>
            <span class="mono">
              · {t(locale, 'kaizen.trendLegendHabits')}: {view.trend.avgHabitPercent}%
            </span>
            <span class="mono">
              · {t(locale, 'kaizen.trendTotalHours')}:{' '}
              {formatMinutesCompact(view.trend.totalProductiveMinutes)}
            </span>
          </figcaption>
        </figure>
      </div>

      {/* Friction Signals */}
      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'kaizen.frictionSignals')}</h2>
          <span class="text-xs text-secondary mono">
            {t(locale, 'kaizen.deviationCounts', {
              moved: view.summary.movedBlocks,
              partial: view.summary.partialBlocks,
              skipped: view.summary.skippedBlocks,
            })}
          </span>
        </div>
        {view.summary.frictionStats.length === 0 ? (
          <p class="text-sm text-secondary">{t(locale, 'kaizen.noFriction')}</p>
        ) : (
          <div class="row-wrap">
            {view.summary.frictionStats.map((fs) => (
              <span key={fs.tag} class="badge mono">
                {frictionLabel(fs.tag, locale)} · {fs.count}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Weekly Goals & Habits Breakdown */}
      <div class="grid-2">
        <div class="card">
          <h2 class="card-title">{t(locale, 'kaizen.weeklyGoals')}</h2>
          <ul class="list-clean">
            {view.goalProgress.map((g) => (
              <li key={g.goalId} class="stack-sm">
                <div class="row-between text-sm">
                  <span>{g.title}</span>
                  <span class="mono text-xs">{Math.round(g.ratio * 100)}%</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style={{ width: `${Math.round(g.ratio * 100)}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div class="card">
          <h2 class="card-title">{t(locale, 'kaizen.dailyHabits')}</h2>
          <ul class="list-clean">
            {view.habitProgress.map((h) => (
              <li key={h.habitId} class="row-between text-sm">
                <span>{h.title}</span>
                <span class="mono text-xs">
                  {t(locale, 'kaizen.habitDays', { done: h.completedDays, target: h.targetDays })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Reflection Notes */}
      <form class="card" onSubmit={submitReview}>
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'kaizen.notesTitle')}</h2>
          {savedBanner && <span class="badge">{t(locale, 'kaizen.saved')}</span>}
        </div>
        <div class="field">
          <label class="field-label" for="kz-keep">{t(locale, 'kaizen.keepLabel')}</label>
          <textarea
            id="kz-keep"
            class="field-textarea"
            placeholder={t(locale, 'kaizen.keepPlaceholder')}
            value={keepNote}
            onInput={(e) => setKeepNote((e.currentTarget as HTMLTextAreaElement).value)}
          />
        </div>
        <div class="field">
          <label class="field-label" for="kz-adjust">{t(locale, 'kaizen.adjustLabel')}</label>
          <textarea
            id="kz-adjust"
            class="field-textarea"
            placeholder={t(locale, 'kaizen.adjustPlaceholder')}
            value={adjustNote}
            onInput={(e) => setAdjustNote((e.currentTarget as HTMLTextAreaElement).value)}
          />
        </div>
        <div>
          <button type="submit" class="btn btn-primary" disabled={busy}>
            {t(locale, 'kaizen.saveReview')}
          </button>
        </div>
      </form>
    </section>
  );
}
