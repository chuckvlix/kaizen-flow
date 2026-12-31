import type { SyncLiveState } from '../core/client';
import { formatLastSynced } from '../format';
import { t, type Locale } from '../i18n';
import type { ThemeChoice } from '../theme';

export interface SettingsScreenProps {
  locale: Locale;
  theme: ThemeChoice;
  email: string | null;
  syncState: SyncLiveState;
  busy: boolean;
  onSyncNow: () => void;
  onSignOut: () => void;
  onChangeLocale: (next: Locale) => void;
  onChangeTheme: (next: ThemeChoice) => void;
}

export function SettingsScreen({
  locale,
  theme,
  email,
  syncState,
  busy,
  onSyncNow,
  onSignOut,
  onChangeLocale,
  onChangeTheme,
}: SettingsScreenProps) {
  const statusBadge =
    syncState.status === 'syncing'
      ? t(locale, 'account.syncing')
      : syncState.status === 'offline'
        ? t(locale, 'account.badgeOffline')
        : syncState.status === 'synced'
          ? t(locale, 'account.badgeSupabase')
          : syncState.status;

  const formattedLast = formatLastSynced(syncState.lastSyncedAt, locale);

  return (
    <section class="stack">
      <h1 class="page-title">{t(locale, 'settings.title')}</h1>

      <div class="card">
        <div class="row-between">
          <h2 class="card-title">{t(locale, 'account.cloudSync')}</h2>
          <span
            class={`badge mono ${syncState.status === 'error' ? 'badge-signal' : syncState.status === 'synced' ? 'badge-solid' : ''}`}
          >
            {statusBadge}
          </span>
        </div>
        {email && <p class="text-sm"><strong>{email}</strong></p>}
        <p class="text-sm text-secondary mono">
          {syncState.pendingCount > 0
            ? `${syncState.pendingCount} pending`
            : formattedLast
              ? `${t(locale, 'account.badgeSupabase')} · ${formattedLast}`
              : statusBadge}
        </p>
        {syncState.lastError && (
          <div role="alert" class="error-box">
            {syncState.lastError}
          </div>
        )}
        <div class="row-wrap">
          <button
            type="button"
            class="btn btn-primary"
            disabled={busy || syncState.status === 'syncing'}
            onClick={onSyncNow}
          >
            {syncState.status === 'syncing' ? t(locale, 'account.syncing') : t(locale, 'account.syncNow')}
          </button>
          <button type="button" class="btn btn-secondary" disabled={busy} onClick={onSignOut}>
            {t(locale, 'account.signOut')}
          </button>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">{t(locale, 'theme.cardTitle')}</h2>
        <p class="text-sm text-secondary">{t(locale, 'theme.cardDesc')}</p>
        <div class="segmented" role="group" aria-label={t(locale, 'theme.cardTitle')}>
          {(['system', 'light', 'dark'] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={theme === choice}
              onClick={() => onChangeTheme(choice)}
            >
              {t(locale, `theme.${choice}` as 'theme.system')}
            </button>
          ))}
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">{t(locale, 'lang.cardTitle')}</h2>
        <p class="text-sm text-secondary">{t(locale, 'lang.cardDesc')}</p>
        <div class="segmented" role="group" aria-label={t(locale, 'lang.cardTitle')}>
          <button
            type="button"
            aria-pressed={locale === 'en'}
            onClick={() => onChangeLocale('en')}
          >
            {t(locale, 'lang.english')}
          </button>
          <button
            type="button"
            aria-pressed={locale === 'es'}
            onClick={() => onChangeLocale('es')}
          >
            {t(locale, 'lang.spanish')}
          </button>
        </div>
      </div>
    </section>
  );
}
