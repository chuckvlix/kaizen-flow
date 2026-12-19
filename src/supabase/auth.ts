import { PostgrestClient } from '@supabase/postgrest-js';
import type { Store } from '../../app.contract.d.ts';

export function normalizeSupabaseConfig(
  rawUrl?: string | null,
  rawKey?: string | null,
): { project: string; key: string } {
  const project = (rawUrl ?? '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:54321';
  const key = (rawKey ?? '').trim() || 'anon-key';
  return { project, key };
}

// Declared settings in app.json `env`: inlined at build; neither is a secret.
const RAW_PROJECT = import.meta.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
const RAW_KEY = import.meta.env.SUPABASE_KEY ?? 'anon-key';
const NORMALIZED_CONFIG = normalizeSupabaseConfig(RAW_PROJECT, RAW_KEY);
export const PROJECT = NORMALIZED_CONFIG.project;
const KEY = NORMALIZED_CONFIG.key;
export const SESSION = 'supabase.session';

export const supabaseGrants = `net.fetch ${RAW_PROJECT}\nsecret.keep ${SESSION}`;

export interface SupabaseUser {
  id: string;
  email?: string;
  is_anonymous?: boolean;
}

export interface SupabaseSession {
  project: string;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number;
  user: SupabaseUser;
}

export class AuthError extends Error {
  readonly reason: string;
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.reason = code;
  }
}

export type SignUpOutcome =
  | { status: 'signed_in'; session: SupabaseSession }
  | { status: 'confirmation_required'; email: string };

const ENDED_REFRESH_CODES = [
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
];

type LeasedStore = Store & {
  exclusive?: <T>(name: string, work: () => Promise<T>) => Promise<T>;
};

async function exclusive<T>(store: Store, work: () => Promise<T>): Promise<T> {
  type Done = { value: T } | { error: unknown };
  const leased = store as LeasedStore;
  if (typeof leased.exclusive !== 'function') {
    return work();
  }
  const done = await leased.exclusive(SESSION, () =>
    work().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    ),
  );
  if ('error' in done) throw done.error;
  return done.value;
}

/** Read stored session only when it matches the configured Supabase project URL. */
export function getStoredSession(store: Store): SupabaseSession | null {
  const raw = store.get(SESSION);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SupabaseSession | null;
    return parsed?.project === PROJECT ? parsed : null;
  } catch {
    return null;
  }
}

function parseSessionReply(out: Record<string, unknown>, status: number, nowMs: number): SupabaseSession {
  const user = out.user as { id?: unknown; email?: unknown; is_anonymous?: unknown } | undefined;
  if (
    typeof out.access_token !== 'string' ||
    typeof out.refresh_token !== 'string' ||
    typeof user?.id !== 'string' ||
    typeof out.expires_in !== 'number' ||
    !(out.expires_in > 0)
  ) {
    throw new AuthError(status, 'bad_session', 'Auth answered no session');
  }
  return {
    project: PROJECT,
    access_token: out.access_token,
    refresh_token: out.refresh_token,
    expires_in: out.expires_in,
    expires_at: Math.floor(nowMs / 1000) + out.expires_in,
    user: {
      id: user.id,
      email: typeof user.email === 'string' ? user.email : undefined,
      is_anonymous: Boolean(user.is_anonymous),
    },
  };
}

async function postAuthJson(
  path: string,
  body: object,
  jwt = KEY,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${PROJECT}/auth/v1/${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${jwt}`,
      'Content-Type': 'application/json',
    },
  });
  let out: Record<string, unknown> = {};
  try {
    out = (await res.json()) as Record<string, unknown>;
  } catch {
    out = {};
  }
  if (!res.ok) {
    const code =
      typeof out.error_code === 'string'
        ? out.error_code
        : typeof out.error === 'string'
          ? out.error
          : '';
    const msg =
      typeof out.msg === 'string'
        ? out.msg
        : typeof out.message === 'string'
          ? out.message
          : typeof out.error_description === 'string'
            ? out.error_description
            : `Auth answered ${res.status}`;
    throw new AuthError(res.status, code, msg);
  }
  return { status: res.status, data: out };
}

async function authWithSession(
  store: Store,
  nowMs: number,
  path: string,
  body: object,
  jwt = KEY,
): Promise<SupabaseSession> {
  const { status, data } = await postAuthJson(path, body, jwt);
  const s = parseSessionReply(data, status, nowMs);
  store.set(SESSION, JSON.stringify(s));
  return s;
}

const isRefreshDue = (s: SupabaseSession | null, nowMs?: number): s is SupabaseSession =>
  s !== null &&
  nowMs !== undefined &&
  s.expires_at * 1000 - nowMs <= Math.min(300_000, s.expires_in * 250);

async function refreshSession(
  store: Store,
  s: SupabaseSession,
  nowMs: number,
): Promise<SupabaseSession | null> {
  const ask = () =>
    authWithSession(store, nowMs, 'token?grant_type=refresh_token', {
      refresh_token: s.refresh_token,
    });
  try {
    return await ask().catch((e: unknown) => {
      if (e instanceof AuthError) throw e;
      return ask();
    });
  } catch (e) {
    if (!(e instanceof AuthError && ENDED_REFRESH_CODES.includes(e.code))) throw e;
    store.forget(SESSION);
    return null;
  }
}

/** Return the active session, refreshing under an exclusive store lease when near expiry. */
export async function session(store: Store, nowMs?: number): Promise<SupabaseSession | null> {
  const current = getStoredSession(store);
  if (!isRefreshDue(current, nowMs)) return current;
  return exclusive(store, async () => {
    const latest = getStoredSession(store);
    return isRefreshDue(latest, nowMs) ? refreshSession(store, latest, nowMs!) : latest;
  });
}

/** Sign in with email and password via Supabase GoTrue. */
export function signInWithPassword(
  store: Store,
  email: string,
  password: string,
  nowMs: number,
): Promise<SupabaseSession> {
  return exclusive(store, () =>
    authWithSession(store, nowMs, 'token?grant_type=password', {
      email: email.trim(),
      password,
    }),
  );
}

/** Create a new Supabase account with email and password. */
export function signUpWithPassword(
  store: Store,
  email: string,
  password: string,
  nowMs: number,
): Promise<SignUpOutcome> {
  const cleanEmail = email.trim();
  return exclusive(store, async () => {
    const { status, data } = await postAuthJson('signup', {
      email: cleanEmail,
      password,
    });
    if (typeof data.access_token === 'string' && typeof data.refresh_token === 'string') {
      const s = parseSessionReply(data, status, nowMs);
      store.set(SESSION, JSON.stringify(s));
      return { status: 'signed_in', session: s };
    }
    return { status: 'confirmation_required', email: cleanEmail };
  });
}

/** Sign out locally and revoke the remote refresh token best-effort. */
export const signOut = (store: Store, nowMs: number): Promise<void> =>
  exclusive(store, async () => {
    let s = getStoredSession(store);
    if (isRefreshDue(s, nowMs)) {
      s = await refreshSession(store, s, nowMs).catch(() => s);
    }
    store.forget(SESSION);
    if (s !== null) {
      await fetch(`${PROJECT}/auth/v1/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: KEY, Authorization: `Bearer ${s.access_token}` },
      }).catch(() => undefined);
    }
  });

/** Create an authenticated PostgREST client for the current user session. */
export async function createSupabaseDb(
  store: Store,
  nowMs?: number,
  expectedUserId?: string,
): Promise<{ user: SupabaseUser; db: PostgrestClient }> {
  const s = await session(store, nowMs);
  if (s === null || (expectedUserId !== undefined && s.user.id !== expectedUserId)) {
    throw new AuthError(401, 'signed_out', 'Signed out');
  }
  const headers = { apikey: KEY, Authorization: `Bearer ${s.access_token}` };
  return {
    user: s.user,
    db: new PostgrestClient(`${PROJECT}/rest/v1`, { headers }),
  };
}
