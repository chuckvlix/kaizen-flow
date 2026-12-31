import { useState } from 'preact/hooks';
import { t, type Locale } from '../i18n';
import type { ThemeChoice } from '../theme';

export interface LoginScreenProps {
  locale: Locale;
  theme: ThemeChoice;
  busy: boolean;
  errorText: string;
  onSubmit: (email: string, password: string) => void;
  onChangeLocale: (next: Locale) => void;
  onChangeTheme: (next: ThemeChoice) => void;
}

/** Authorized-only sign-in form following autofill and accessibility guidelines. */
export function LoginScreen({
  locale,
  theme,
  busy,
  errorText,
  onSubmit,
  onChangeLocale,
  onChangeTheme,
}: LoginScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    if (busy) return;
    onSubmit(email, password);
  };

  return (
    <main id="main-content" class="login-shell">
      <div class="login-card">
        <div class="row-between">
          <div class="brand-row">
            <img class="brand-mark" src="/assets/icons/brand.svg" alt="" width={28} height={28} />
            <span class="brand-name">Kaizen Flow</span>
          </div>
          <div class="row">
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              aria-label={t(locale, 'lang.toggleAria')}
              onClick={() => onChangeLocale(locale === 'en' ? 'es' : 'en')}
            >
              {locale.toUpperCase()}
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              aria-label={
                theme === 'dark' ? t(locale, 'theme.switchToLight') : t(locale, 'theme.switchToDark')
              }
              onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark' ? t(locale, 'theme.light') : t(locale, 'theme.dark')}
            </button>
          </div>
        </div>

        <div class="stack-sm">
          <h1 class="page-title">{t(locale, 'account.signIn')}</h1>
          <p class="page-subtitle">{t(locale, 'account.loginSubtitle')}</p>
        </div>

        <form class="stack" onSubmit={handleSubmit}>
          <div class="field">
            <label class="field-label" for="login-email">
              {t(locale, 'account.emailLabel')}
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              class="field-input"
              autocomplete="username"
              spellcheck={false}
              enterKeyHint="next"
              required
              value={email}
              onInput={(e) => setEmail((e.currentTarget as HTMLInputElement).value)}
            />
          </div>

          <div class="field">
            <label class="field-label" for="login-password">
              {t(locale, 'account.passwordLabel')}
            </label>
            <div class="password-row">
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                class="field-input"
                autocomplete="current-password"
                enterKeyHint="done"
                required
                value={password}
                onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {errorText && (
            <div role="alert" class="error-box">
              {errorText}
            </div>
          )}

          <button type="submit" class="btn btn-primary" disabled={busy}>
            {busy ? t(locale, 'account.signingIn') : t(locale, 'account.signIn')}
          </button>
        </form>

        <p class="text-xs text-secondary">{t(locale, 'account.authorizedOnlyFooter')}</p>
      </div>
    </main>
  );
}
