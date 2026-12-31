import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { GoalsScreen } from './components/GoalsScreen';
import { KaizenScreen } from './components/KaizenScreen';
import { LoginScreen } from './components/LoginScreen';
import { ModesScreen } from './components/ModesScreen';
import { SettingsScreen } from './components/SettingsScreen';
import { TodayScreen } from './components/TodayScreen';
import {
  KaizenClient,
  MissingConfigError,
  type SyncLiveState,
} from './core/client';
import type {
  GoalsViewDto,
  KaizenViewDto,
  ModesViewDto,
  TodayViewDto,
} from './core/types';
import { addDaysLocal, localDateKey, localUtcOffsetMinutes } from './format';
import {
  detectInitialLocale,
  persistLocale,
  t,
  type Locale,
  type StringKey,
} from './i18n';
import {
  COLOR_SCHEME_STORAGE_KEY,
  applyThemeChoice,
  parseStoredTheme,
  readStoredTheme,
  type ThemeChoice,
} from './theme';

type Tab = 'today' | 'goals' | 'kaizen' | 'modes' | 'settings';

const TABS: ReadonlyArray<{ id: Tab; labelKey: StringKey; shortIcon: string }> = [
  { id: 'today', labelKey: 'nav.today', shortIcon: '◷' },
  { id: 'goals', labelKey: 'nav.goals', shortIcon: '◎' },
  { id: 'kaizen', labelKey: 'nav.kaizen', shortIcon: '↗' },
  { id: 'modes', labelKey: 'nav.modes', shortIcon: '▦' },
  { id: 'settings', labelKey: 'nav.settings', shortIcon: '⚙' },
];

const INITIAL_SYNC_STATE: SyncLiveState = {
  status: 'idle',
  pendingCount: 0,
  lastSyncedAt: 0,
  lastError: null,
};

function syncBadgeLabel(state: SyncLiveState, locale: Locale): string {
  switch (state.status) {
    case 'syncing':
      return t(locale, 'account.syncing');
    case 'offline':
      return t(locale, 'account.badgeOffline');
    case 'synced':
      return t(locale, 'account.badgeSupabase');
    case 'pending':
      return state.pendingCount > 0 ? `${state.pendingCount} pending` : 'Pending';
    case 'error':
      return t(locale, 'common.syncError');
    default:
      return 'Idle';
  }
}

export function App() {
  const [locale, setLocale] = useState<Locale>(() => detectInitialLocale());
  const [theme, setTheme] = useState<ThemeChoice>(() => readStoredTheme());

  const [booting, setBooting] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  const [syncState, setSyncState] = useState<SyncLiveState>(INITIAL_SYNC_STATE);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncRevision, setSyncRevision] = useState(0);
  const [announcement, setAnnouncement] = useState('');

  const [tab, setTab] = useState<Tab>('today');
  const [dayOffset, setDayOffset] = useState(0);
  const [weekOffset, setWeekOffset] = useState(0);
  const [kaizenWindowWeeks, setKaizenWindowWeeks] = useState(12);

  const [todayView, setTodayView] = useState<TodayViewDto | null>(null);
  const [goalsView, setGoalsView] = useState<GoalsViewDto | null>(null);
  const [modesView, setModesView] = useState<ModesViewDto | null>(null);
  const [kaizenView, setKaizenView] = useState<KaizenViewDto | null>(null);
  const [viewError, setViewError] = useState('');

  const clientRef = useRef<KaizenClient | null>(null);
  const loadSeqRef = useRef(0);
  const lastStatusRef = useRef<SyncLiveState['status']>('idle');

  const announce = useCallback((message: string) => {
    setAnnouncement('');
    // Queue microtask so repeated identical messages still re-announce politely.
    queueMicrotask(() => setAnnouncement(message));
  }, []);

  const handleChangeLocale = useCallback((next: Locale) => {
    setLocale(next);
    persistLocale(next);
  }, []);

  const handleChangeTheme = useCallback((next: ThemeChoice) => {
    setTheme(next);
    applyThemeChoice(next);
  }, []);

  // Keep <html lang> aligned with the active locale on boot.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Synchronize theme preference across browser tabs.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === COLOR_SCHEME_STORAGE_KEY) {
        const next = parseStoredTheme(event.newValue);
        setTheme(next);
        const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
        if (meta) {
          meta.content = next === 'system' ? 'light dark' : next;
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Update document title for SPA navigation accessibility.
  useEffect(() => {
    if (configError) {
      document.title = 'Configuration Required — Kaizen Flow';
    } else if (!signedIn) {
      document.title = `${t(locale, 'account.signIn')} — Kaizen Flow`;
    } else {
      const current = TABS.find((item) => item.id === tab);
      const label = current ? t(locale, current.labelKey) : 'Kaizen Flow';
      document.title = `${label} — Kaizen Flow`;
    }
  }, [configError, signedIn, tab, locale]);

  // Initialize WASM client once on mount.
  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
      try {
        const client = await KaizenClient.init({
          onSyncState: (next) => {
            if (cancelled) return;
            setSyncState(next);
            if (next.status !== lastStatusRef.current) {
              lastStatusRef.current = next.status;
              if (next.status === 'error' && next.lastError) {
                announce(next.lastError);
              }
            }
          },
          onDataSynced: () => {
            if (cancelled) return;
            setSyncRevision((n) => n + 1);
          },
        });
        if (cancelled) {
          client.dispose();
          return;
        }
        clientRef.current = client;
        const status = await client.getAccountStatus();
        if (cancelled) return;
        setSignedIn(status.signedIn);
        setEmail(status.email);
        setBooting(false);
        if (status.signedIn) {
          void client.runDueSync();
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof MissingConfigError) {
          setConfigError(err.message);
        } else {
          setConfigError(err instanceof Error ? err.message : String(err));
        }
        setBooting(false);
      }
    };

    void boot();
    return () => {
      cancelled = true;
      clientRef.current?.dispose();
      clientRef.current = null;
    };
  }, [announce]);

  const loadActiveView = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !signedIn) return;
    if (tab === 'settings') {
      setViewError('');
      return;
    }

    const seq = ++loadSeqRef.current;
    setViewError('');

    try {
      const todayKey = localDateKey();
      if (tab === 'today') {
        const dateKey = addDaysLocal(todayKey, dayOffset);
        const view = await client.getTodayView(dateKey, localUtcOffsetMinutes());
        if (loadSeqRef.current === seq) setTodayView(view);
      } else if (tab === 'goals') {
        const view = await client.getGoalsView(todayKey);
        if (loadSeqRef.current === seq) setGoalsView(view);
      } else if (tab === 'modes') {
        const view = await client.getModesView();
        if (loadSeqRef.current === seq) setModesView(view);
      } else if (tab === 'kaizen') {
        const anchorKey = addDaysLocal(todayKey, weekOffset * 7);
        const view = await client.getKaizenView(anchorKey, kaizenWindowWeeks);
        if (loadSeqRef.current === seq) setKaizenView(view);
      }
    } catch (err) {
      if (loadSeqRef.current === seq) {
        const msg = err instanceof Error ? err.message : String(err);
        setViewError(msg);
        announce(msg);
      }
    }
  }, [signedIn, tab, dayOffset, weekOffset, kaizenWindowWeeks, announce]);

  useEffect(() => {
    if (signedIn && !booting) {
      void loadActiveView();
    }
  }, [signedIn, booting, syncRevision, loadActiveView]);

  const handleSignIn = useCallback(
    async (userEmail: string, password: string) => {
      const client = clientRef.current;
      if (!client) return;
      setAuthBusy(true);
      setAuthError('');
      try {
        const res = await client.signIn(userEmail, password);
        setSignedIn(res.signedIn);
        setEmail(res.email);
        setTab('today');
        setDayOffset(0);
        setWeekOffset(0);
        if (res.syncError) {
          setViewError(res.syncError);
          announce(res.syncError);
        } else {
          announce(t(locale, 'account.badgeSupabase'));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setAuthError(msg);
      } finally {
        setAuthBusy(false);
      }
    },
    [locale, announce],
  );

  const handleSyncNow = useCallback(async () => {
    const client = clientRef.current;
    if (!client || syncBusy) return;
    setSyncBusy(true);
    try {
      const cycle = await client.syncNow();
      if (cycle.error) {
        setViewError(cycle.error);
        announce(cycle.error);
      } else {
        announce(t(locale, 'account.badgeSupabase'));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setViewError(msg);
      announce(msg);
    } finally {
      setSyncBusy(false);
    }
  }, [syncBusy, locale, announce]);

  const handleSignOut = useCallback(async () => {
    const client = clientRef.current;
    if (!client || syncBusy) return;
    setSyncBusy(true);
    try {
      await client.signOut();
      setSignedIn(false);
      setEmail(null);
      setTodayView(null);
      setGoalsView(null);
      setModesView(null);
      setKaizenView(null);
      setViewError('');
      setAuthError('');
      setTab('today');
      setDayOffset(0);
      setWeekOffset(0);
      setSyncState(INITIAL_SYNC_STATE);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setViewError(msg);
      announce(msg);
    } finally {
      setSyncBusy(false);
    }
  }, [syncBusy, announce]);

  const handleError = useCallback(
    (msg: string) => {
      setViewError(msg);
      announce(msg);
    },
    [announce],
  );

  const handleSelectTab = useCallback((next: Tab) => {
    setTab(next);
    setViewError('');
  }, []);

  const liveRegion = (
    <div class="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {announcement}
    </div>
  );

  if (configError) {
    return (
      <>
        {liveRegion}
        <main id="main-content" class="login-shell">
          <div class="login-card stack">
            <div class="brand-row">
              <img class="brand-mark" src="/assets/icons/brand.svg" alt="" width={28} height={28} />
              <span class="brand-name">Kaizen Flow</span>
            </div>
            <h1 class="page-title">Configuration Required</h1>
            <div role="alert" class="error-box">
              {configError}
            </div>
            <p class="text-sm text-secondary">
              Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_KEY</code> (or{' '}
              <code>SUPABASE_URL</code> and <code>SUPABASE_KEY</code>) in <code>.env.local</code>,
              then rebuild or restart the dev server.
            </p>
          </div>
        </main>
      </>
    );
  }

  if (booting) {
    return (
      <>
        {liveRegion}
        <main id="main-content" class="login-shell">
          <div class="login-card stack" aria-busy="true">
            <div class="brand-row">
              <img class="brand-mark" src="/assets/icons/brand.svg" alt="" width={28} height={28} />
              <span class="brand-name">Kaizen Flow</span>
            </div>
            <p class="text-sm text-secondary">Loading local workspace…</p>
          </div>
        </main>
      </>
    );
  }

  if (!signedIn) {
    return (
      <>
        {liveRegion}
        <LoginScreen
          locale={locale}
          theme={theme}
          busy={authBusy}
          errorText={authError}
          onSubmit={handleSignIn}
          onChangeLocale={handleChangeLocale}
          onChangeTheme={handleChangeTheme}
        />
      </>
    );
  }

  const client = clientRef.current;
  if (!client) return null;

  const badgeText = syncBadgeLabel(syncState, locale);
  const badgeClass =
    syncState.status === 'error'
      ? 'badge mono badge-signal'
      : syncState.status === 'synced'
        ? 'badge mono badge-solid'
        : 'badge mono';

  return (
    <div class="app-shell">
      <a class="skip-link visually-hidden" href="#main-content">
        Skip to content
      </a>
      {liveRegion}

      <aside class="sidebar">
        <div class="brand-row">
          <img class="brand-mark" src="/assets/icons/brand.svg" alt="" width={28} height={28} />
          <span class="brand-name">Kaizen Flow</span>
        </div>

        <nav aria-label="Primary">
          <ul>
            {TABS.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  class="nav-btn"
                  aria-current={tab === item.id ? 'page' : undefined}
                  onClick={() => handleSelectTab(item.id)}
                >
                  <span aria-hidden="true">{item.shortIcon}</span>
                  <span>{t(locale, item.labelKey)}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div class="stack-sm" style={{ marginTop: 'auto' }}>
          <div class="row-between">
            <span class={badgeClass}>{badgeText}</span>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              disabled={syncBusy || syncState.status === 'syncing'}
              onClick={handleSyncNow}
            >
              {syncBusy || syncState.status === 'syncing'
                ? t(locale, 'account.syncing')
                : t(locale, 'account.syncNow')}
            </button>
          </div>
          {email && <p class="text-xs text-secondary">{email}</p>}
        </div>
      </aside>

      <main id="main-content" class="main-area" tabIndex={-1}>
        {tab === 'today' && (
          <TodayScreen
            client={client}
            locale={locale}
            view={todayView}
            errorText={viewError}
            onPrevDay={() => setDayOffset((d) => d - 1)}
            onNextDay={() => setDayOffset((d) => d + 1)}
            onResetDay={() => setDayOffset(0)}
            onRefresh={loadActiveView}
            onError={handleError}
          />
        )}

        {tab === 'goals' && (
          <GoalsScreen
            client={client}
            locale={locale}
            view={goalsView}
            errorText={viewError}
            onRefresh={loadActiveView}
            onError={handleError}
          />
        )}

        {tab === 'kaizen' && (
          <KaizenScreen
            client={client}
            locale={locale}
            view={kaizenView}
            windowWeeks={kaizenWindowWeeks}
            errorText={viewError}
            onPrevWeek={() => setWeekOffset((w) => w - 1)}
            onNextWeek={() => setWeekOffset((w) => w + 1)}
            onResetWeek={() => setWeekOffset(0)}
            onPickWindow={(weeks) => setKaizenWindowWeeks(weeks)}
            onRefresh={loadActiveView}
            onError={handleError}
          />
        )}

        {tab === 'modes' && (
          <ModesScreen
            client={client}
            locale={locale}
            view={modesView}
            errorText={viewError}
            onRefresh={loadActiveView}
            onError={handleError}
          />
        )}

        {tab === 'settings' && (
          <SettingsScreen
            locale={locale}
            theme={theme}
            email={email}
            syncState={syncState}
            busy={syncBusy}
            onSyncNow={handleSyncNow}
            onSignOut={handleSignOut}
            onChangeLocale={handleChangeLocale}
            onChangeTheme={handleChangeTheme}
          />
        )}
      </main>

      <nav class="bottom-nav" aria-label="Quick navigation">
        <ul>
          {TABS.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                class="nav-btn"
                aria-current={tab === item.id ? 'page' : undefined}
                onClick={() => handleSelectTab(item.id)}
              >
                <span aria-hidden="true">{item.shortIcon}</span>
                <span>{t(locale, item.labelKey)}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
