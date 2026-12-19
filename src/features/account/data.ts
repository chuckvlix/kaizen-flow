import type { Sources } from '../../../app.contract.d.ts';
import { ensureSeeded } from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import {
  AuthError,
  createSupabaseDb,
  getStoredSession,
  signInWithPassword,
  signOut,
  signUpWithPassword,
  supabaseGrants,
} from '../../supabase/auth.ts';
import {
  clearLocalUserData,
  countPendingChanges,
  createPostgrestSyncClient,
  getSyncMeta,
  syncWithCloud,
} from '../../sync/engine.ts';
import { isSpanishLocale } from '../shared/format.ts';

export const accountGrants = supabaseGrants;

function formatPendingLabel(
  signedIn: boolean,
  pendingCount: number,
  lastSyncedAt: number,
  locale = 'en',
): string {
  const es = isSpanishLocale(locale);
  if (!signedIn) {
    if (pendingCount > 0) {
      return es
        ? `Modo sin conexión · ${pendingCount} ${pendingCount === 1 ? 'cambio pendiente' : 'cambios pendientes'}`
        : `Offline mode · ${pendingCount} local ${pendingCount === 1 ? 'item' : 'items'} ready to sync`;
    }
    return es ? 'Modo sin conexión · SQLite activo' : 'Offline mode · SQLite active';
  }
  if (pendingCount > 0) {
    return es
      ? `${pendingCount} ${pendingCount === 1 ? 'cambio pendiente' : 'cambios pendientes'}`
      : `${pendingCount} pending ${pendingCount === 1 ? 'change' : 'changes'}`;
  }
  if (lastSyncedAt > 0) {
    return es ? 'Todo sincronizado' : 'All changes synced';
  }
  return es ? 'Conectado · Listo para sincronizar' : 'Connected · Ready to sync';
}

function emptyAccountView(signedIn: boolean, userId: string, email: string, locale = 'en') {
  return {
    signedIn,
    userId,
    email,
    pendingCount: 0,
    lastSyncedAt: 0,
    statusLabel: formatPendingLabel(signedIn, 0, 0, locale),
  };
}

function friendlyAuthError(err: unknown, fallback: string): string {
  if (err instanceof AuthError) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

export const accountSources: Pick<
  Sources,
  'loadAccountView' | 'signInAccount' | 'signUpAccount' | 'syncNow' | 'signOutAccount'
> = {
  loadAccountView: async ([locale, nowMs], store, storage) => {
    const s = getStoredSession(store);
    const signedIn = s !== null;
    const userId = s?.user.id ?? '';
    const email = s?.user.email ?? '';

    try {
      return await useDb(storage, async (db) => {
        await ensureSeeded(db, nowMs);
        const [pendingCount, lastSyncedStr] = await Promise.all([
          countPendingChanges(db),
          getSyncMeta(db, 'last_synced_at'),
        ]);
        const lastSyncedAt = lastSyncedStr ? Number(lastSyncedStr) : 0;
        return {
          signedIn,
          userId,
          email,
          pendingCount,
          lastSyncedAt,
          statusLabel: formatPendingLabel(signedIn, pendingCount, lastSyncedAt, locale),
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return emptyAccountView(signedIn, userId, email, locale);
      }
      throw err;
    }
  },

  signInAccount: async ([email, password, nowMs], store, storage) => {
    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { ok: false, error: 'Enter a valid email address.' };
    }
    if (!password) {
      return { ok: false, error: 'Enter your password.' };
    }

    try {
      const s = await signInWithPassword(store, cleanEmail, password, nowMs);
      // Best-effort initial sync: sign-in succeeds even if sync fails offline.
      try {
        const client = await createSupabaseDb(store, nowMs, s.user.id);
        await useDb(storage, (db) =>
          syncWithCloud(db, createPostgrestSyncClient(client.db), client.user.id, nowMs),
        );
      } catch {
        // Keep local data queued with sync_state = 'pending' until next Sync Now.
      }
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err, 'Could not sign in.') };
    }
  },

  signUpAccount: async ([email, password, nowMs], store, storage) => {
    const cleanEmail = email.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      return { ok: false, error: 'Enter a valid email address.' };
    }
    if (password.length < 6) {
      return { ok: false, error: 'Password must be at least 6 characters.' };
    }

    try {
      const outcome = await signUpWithPassword(store, cleanEmail, password, nowMs);
      if (outcome.status === 'confirmation_required') {
        return {
          ok: false,
          error: `Account created for ${outcome.email}. Check your email to confirm, then sign in.`,
        };
      }
      try {
        const client = await createSupabaseDb(store, nowMs, outcome.session.user.id);
        await useDb(storage, (db) =>
          syncWithCloud(db, createPostgrestSyncClient(client.db), client.user.id, nowMs),
        );
      } catch {
        // Keep pending changes queued locally.
      }
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err, 'Could not create account.') };
    }
  },

  syncNow: async ([nowMs], store, storage) => {
    try {
      const client = await createSupabaseDb(store, nowMs);
      await useDb(storage, (db) =>
        syncWithCloud(db, createPostgrestSyncClient(client.db), client.user.id, nowMs),
      );
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err, 'Sync failed while offline.') };
    }
  },

  signOutAccount: async ([nowMs], store, storage) => {
    await signOut(store, nowMs);
    try {
      await useDb(storage, (db) => clearLocalUserData(db));
    } catch (err) {
      if (!isBakeStorageError(err)) {
        throw err;
      }
    }
    return { ok: true, error: '' };
  },
};
