import type { Sources } from '../../../app.contract.d.ts';
import { ensureUserSeeded } from '../../db/repo.ts';
import { isBakeStorageError, useDb } from '../../db/sqlite.ts';
import {
  AuthError,
  createSupabaseDb,
  getStoredSession,
  signInWithPassword,
  signOut,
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
    return es ? 'Inicio de sesión requerido' : 'Sign in required';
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

function emptyAccountView(
  loaded: boolean,
  signedIn: boolean,
  userId: string,
  email: string,
  locale = 'en',
) {
  return {
    loaded,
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
  'loadAccountView' | 'signInAccount' | 'syncNow' | 'signOutAccount'
> = {
  loadAccountView: async ([locale, _nowMs], store, storage) => {
    const s = getStoredSession(store);
    const signedIn = s !== null;
    const userId = s?.user.id ?? '';
    const email = s?.user.email ?? '';

    if (!signedIn) {
      return emptyAccountView(true, false, '', '', locale);
    }

    try {
      return await useDb(storage, async (db) => {
        const [pendingCount, lastSyncedStr] = await Promise.all([
          countPendingChanges(db),
          getSyncMeta(db, 'last_synced_at'),
        ]);
        const lastSyncedAt = lastSyncedStr ? Number(lastSyncedStr) : 0;
        return {
          loaded: true,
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
        return emptyAccountView(true, signedIn, userId, email, locale);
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
      // Sync first so existing accounts pull cleanly without duplicating starter seeds.
      try {
        const client = await createSupabaseDb(store, nowMs, s.user.id);
        const remote = createPostgrestSyncClient(client.db);
        await useDb(storage, async (db) => {
          await syncWithCloud(db, remote, client.user.id, nowMs);
          const seeded = await ensureUserSeeded(db, client.user.id, nowMs);
          if (seeded) {
            await syncWithCloud(db, remote, client.user.id, nowMs);
          }
        });
      } catch {
        // Offline fallback right after login: wipe any prior user's local DB first so accounts never leak,
        // then seed pristine starter rows only if the DB is empty.
        try {
          await useDb(storage, async (db) => {
            const previousOwner = await getSyncMeta(db, 'owner_user_id');
            if (previousOwner && previousOwner !== s.user.id) {
              await clearLocalUserData(db);
            }
            await ensureUserSeeded(db, s.user.id, nowMs, undefined, true);
          });
        } catch {
          // Keep existing local data intact if storage is unavailable (e.g. bake).
        }
      }
      return { ok: true, error: '' };
    } catch (err) {
      return { ok: false, error: friendlyAuthError(err, 'Could not sign in.') };
    }
  },

  syncNow: async ([nowMs], store, storage) => {
    try {
      const client = await createSupabaseDb(store, nowMs);
      const remote = createPostgrestSyncClient(client.db);
      await useDb(storage, async (db) => {
        await syncWithCloud(db, remote, client.user.id, nowMs);
        const seeded = await ensureUserSeeded(db, client.user.id, nowMs);
        if (seeded) {
          await syncWithCloud(db, remote, client.user.id, nowMs);
        }
      });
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
