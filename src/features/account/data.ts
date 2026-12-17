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
  countPendingChanges,
  createPostgrestSyncClient,
  getSyncMeta,
  syncWithCloud,
} from '../../sync/engine.ts';

export const accountGrants = supabaseGrants;

function formatPendingLabel(signedIn: boolean, pendingCount: number, lastSyncedAt: number): string {
  if (!signedIn) {
    return pendingCount > 0
      ? `Offline mode · ${pendingCount} local ${pendingCount === 1 ? 'item' : 'items'} ready to sync`
      : 'Offline mode · SQLite active';
  }
  if (pendingCount > 0) {
    return `${pendingCount} pending ${pendingCount === 1 ? 'change' : 'changes'}`;
  }
  return lastSyncedAt > 0 ? 'All changes synced' : 'Connected · Ready to sync';
}

function emptyAccountView(signedIn: boolean, userId: string, email: string) {
  return {
    signedIn,
    userId,
    email,
    pendingCount: 0,
    lastSyncedAt: 0,
    statusLabel: formatPendingLabel(signedIn, 0, 0),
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
  loadAccountView: async ([nowMs], store, storage) => {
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
          statusLabel: formatPendingLabel(signedIn, pendingCount, lastSyncedAt),
        };
      });
    } catch (err) {
      if (isBakeStorageError(err)) {
        return emptyAccountView(signedIn, userId, email);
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

  signOutAccount: async ([nowMs], store) => {
    await signOut(store, nowMs);
    return { ok: true, error: '' };
  },
};
