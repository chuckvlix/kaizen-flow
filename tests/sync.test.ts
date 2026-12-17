import { Database as BunSqlite } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import type { SQLCommand, SQLExecution, SQLRows, SQLValue, Store } from '../app.contract.d.ts';
import { ensureSeeded, getOrCreateDaySchedule, listGoals, updateBlockStatus } from '../src/db/repo.ts';
import { migrateDb, type DbAdapter } from '../src/db/sqlite.ts';
import {
  AuthError,
  PROJECT,
  SESSION,
  createSupabaseDb,
  session,
  signInWithPassword,
  signOut,
  signUpWithPassword,
} from '../src/supabase/auth.ts';
import type { RemoteRow, SyncTable } from '../src/sync/codec.ts';
import {
  countPendingChanges,
  getSyncMeta,
  syncWithCloud,
  type RemoteSyncClient,
} from '../src/sync/engine.ts';

function createMemoryStore(): Store & { exclusive: <T>(name: string, work: () => Promise<T>) => Promise<T> } {
  const map = new Map<string, string>();
  const locks = new Map<string, Promise<unknown>>();
  return {
    get: (name) => map.get(name) ?? null,
    set: (name, value) => {
      map.set(name, value);
    },
    forget: (name) => {
      map.delete(name);
    },
    has: (name) => map.has(name),
    locked: () => false,
    unlock: async () => null,
    protect: async () => {},
    unprotect: async () => {},
    keepKey: async () => {},
    key: async () => null,
    async exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
      const prev = locks.get(name) ?? Promise.resolve();
      const next = prev.then(() => work());
      locks.set(name, next.catch(() => {}));
      return next;
    },
  };
}

function createMemoryDb(): { adapter: DbAdapter; raw: BunSqlite } {
  const raw = new BunSqlite(':memory:');
  const adapter: DbAdapter = {
    async execute(sql: string, params: SQLValue[] = []): Promise<SQLExecution> {
      const res = raw.prepare(sql).run(...(params as never[]));
      return { changes: res.changes, lastInsertRowid: BigInt(res.lastInsertRowid) };
    },
    async query(sql: string, params: SQLValue[] = []): Promise<SQLRows> {
      const stmt = raw.prepare(sql);
      return { columns: stmt.columnNames, rows: stmt.values(...(params as never[])) as SQLValue[][] };
    },
    async transaction(commands: SQLCommand[]): Promise<SQLExecution[]> {
      const results: SQLExecution[] = [];
      const tx = raw.transaction(() => {
        for (const cmd of commands) {
          const res = raw.prepare(cmd.sql).run(...((cmd.params ?? []) as never[]));
          results.push({ changes: res.changes, lastInsertRowid: BigInt(res.lastInsertRowid) });
        }
      });
      tx();
      return results;
    },
  };
  return { adapter, raw };
}

class InMemoryRemoteSync implements RemoteSyncClient {
  readonly tables = new Map<SyncTable, Map<string, RemoteRow>>();
  readonly pushOrder: SyncTable[] = [];
  currentUserId = 'user-1';

  private bucket(table: SyncTable): Map<string, RemoteRow> {
    let m = this.tables.get(table);
    if (!m) {
      m = new Map();
      this.tables.set(table, m);
    }
    return m;
  }

  async upsert(table: SyncTable, rows: RemoteRow[]): Promise<void> {
    this.pushOrder.push(table);
    const b = this.bucket(table);
    for (const row of rows) {
      b.set(String(row.id), structuredClone(row));
    }
  }

  async pull(table: SyncTable, sinceUpdatedAt: number): Promise<RemoteRow[]> {
    const b = this.bucket(table);
    return Array.from(b.values())
      .filter((r) => String(r.user_id) === this.currentUserId && Number(r.updated_at ?? 0) > sinceUpdatedAt)
      .sort((a, bRow) => Number(a.updated_at ?? 0) - Number(bRow.updated_at ?? 0))
      .map((r) => structuredClone(r));
  }
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('Exact Supabase auth lifecycle', () => {
  test('signs in, refreshes under exclusive lease when due, ignores wrong project, and signs out', async () => {
    const store = createMemoryStore();
    const calls: string[] = [];

    globalThis.fetch = (async (url: unknown) => {
      const target = String(url);
      calls.push(target);
      if (target.endsWith('/auth/v1/token?grant_type=password')) {
        return new Response(
          JSON.stringify({
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            expires_in: 3600,
            user: { id: 'user-1', email: 'dev@kaizen.test', is_anonymous: false },
          }),
          { status: 200 },
        );
      }
      if (target.endsWith('/auth/v1/token?grant_type=refresh_token')) {
        return new Response(
          JSON.stringify({
            access_token: 'access-2',
            refresh_token: 'refresh-2',
            expires_in: 3600,
            user: { id: 'user-1', email: 'dev@kaizen.test', is_anonymous: false },
          }),
          { status: 200 },
        );
      }
      if (target.endsWith('/auth/v1/logout?scope=local')) {
        return new Response('{}', { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const s1 = await signInWithPassword(store, 'dev@kaizen.test', 'secret123', 1_000_000);
    expect(s1.access_token).toBe('access-1');
    expect(s1.user.id).toBe('user-1');

    // Before expiry window: returns cached session without network call
    const cached = await session(store, 1_100_000);
    expect(cached?.access_token).toBe('access-1');
    expect(calls).toHaveLength(1);

    // Near expiry: refreshes using exclusive lease
    const refreshed = await session(store, 1_000_000 + 3_500_000);
    expect(refreshed?.access_token).toBe('access-2');
    expect(calls).toHaveLength(2);

    const client = await createSupabaseDb(store, 1_000_000 + 3_500_000, 'user-1');
    expect(client.user.id).toBe('user-1');

    // Sign out forgets session and calls logout best-effort
    await signOut(store, 1_000_000 + 3_500_000);
    expect(store.get(SESSION)).toBeNull();

    // Session kept for a different project URL is ignored
    store.set(
      SESSION,
      JSON.stringify({
        project: 'https://other-project.supabase.co',
        access_token: 'foreign',
        refresh_token: 'foreign',
        expires_in: 3600,
        expires_at: 99999999,
        user: { id: 'user-x', is_anonymous: false },
      }),
    );
    expect(await session(store)).toBeNull();
  });

  test('handles sign-up confirmation-required and clears ended refresh tokens', async () => {
    const store = createMemoryStore();
    globalThis.fetch = (async (url: unknown) => {
      const target = String(url);
      if (target.endsWith('/auth/v1/signup')) {
        return new Response(JSON.stringify({ id: 'pending-user', email: 'new@kaizen.test' }), {
          status: 200,
        });
      }
      if (target.endsWith('/auth/v1/token?grant_type=refresh_token')) {
        return new Response(
          JSON.stringify({ error_code: 'refresh_token_not_found', msg: 'Expired' }),
          { status: 400 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const signUp = await signUpWithPassword(store, 'new@kaizen.test', 'password123', 1000);
    expect(signUp.status).toBe('confirmation_required');

    // Ended refresh token forgets stored session and returns null
    store.set(
      SESSION,
      JSON.stringify({
        project: PROJECT,
        access_token: 'old',
        refresh_token: 'dead-refresh',
        expires_in: 300,
        expires_at: 100,
        user: { id: 'user-1', is_anonymous: false },
      }),
    );
    expect(await session(store, 1_000_000)).toBeNull();
    expect(store.get(SESSION)).toBeNull();
    await expect(createSupabaseDb(store)).rejects.toBeInstanceOf(AuthError);
  });
});

describe('Offline-first LWW sync engine', () => {
  test('claims guest data, pushes in FK order, merges LWW pulls, handles natural key collisions & user switch', async () => {
    const db1 = createMemoryDb();
    const db2 = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db1.adapter);
      await migrateDb(db2.adapter);

      // Device 1 works offline as guest
      await ensureSeeded(db1.adapter, 1000);
      const day1 = await getOrCreateDaySchedule(db1.adapter, '2026-12-16', 1100);
      await updateBlockStatus(db1.adapter, day1.blocks[0].id, 'done', null, null, '', 1200);
      expect(await countPendingChanges(db1.adapter)).toBeGreaterThan(0);

      // Device 1 signs in as user-1 and syncs -> pushes all tables in FK order
      const report1 = await syncWithCloud(db1.adapter, remote, 'user-1', 1500);
      expect(report1.pushed).toBeGreaterThan(0);
      expect(report1.pendingRemaining).toBe(0);
      expect(await getSyncMeta(db1.adapter, 'owner_user_id')).toBe('user-1');

      // Verify FK dependency order: day_modes & goals pushed before mode_blocks & day_blocks
      expect(remote.pushOrder.indexOf('day_modes')).toBeLessThan(
        remote.pushOrder.indexOf('mode_blocks'),
      );
      expect(remote.pushOrder.indexOf('goals')).toBeLessThan(
        remote.pushOrder.indexOf('goal_milestones'),
      );

      // Device 2 also created its own local day_instance for 2026-12-16 offline (different UUID!) before signing in as user-1
      //Wait: if device 2 has an older updated_at (900 < 1100), pulling device 1's day_instance must replace cleanly without UNIQUE conflict!
      await getOrCreateDaySchedule(db2.adapter, '2026-12-16', 900);
      // Also device 2 edits a local block with a newer timestamp (2500) after pulling? Wait: push first, then simulate remote newer vs local newer.
      const report2 = await syncWithCloud(db2.adapter, remote, 'user-1', 2000);
      expect(report2.pulled).toBeGreaterThan(0);
      const goalsOnDb2 = await listGoals(db2.adapter);
      expect(goalsOnDb2).toHaveLength(3);

      // Simulate LWW conflict: remote updates goal title at t=3000 while db1 has local edit at t=4000
      const remoteGoals = remote.tables.get('goals')!;
      const firstGoal = Array.from(remoteGoals.values())[0];
      const targetGoalId = String(firstGoal.id);
      remoteGoals.set(targetGoalId, { ...firstGoal, title: 'Older Remote Edit', updated_at: 3000 });
      await db1.adapter.execute(
        `UPDATE goals SET title = 'Newer Local Edit', updated_at = 4000, sync_state = 'pending' WHERE id = ?`,
        [targetGoalId],
      );

      // Push sends 4000 to remote, and even if remote returned 3000 during pull, local 4000 wins
      await syncWithCloud(db1.adapter, remote, 'user-1', 4500);
      const goalsAfterLww = await listGoals(db1.adapter);
      expect(goalsAfterLww.find((g) => g.id === targetGoalId)?.title).toBe('Newer Local Edit');

      // Soft-delete tombstone syncs to Device 2
      await db1.adapter.execute(
        `UPDATE goals SET deleted_at = 5000, updated_at = 5000, sync_state = 'pending' WHERE id = ?`,
        [targetGoalId],
      );
      await syncWithCloud(db1.adapter, remote, 'user-1', 5100);
      await syncWithCloud(db2.adapter, remote, 'user-1', 5200);
      const goalsAfterDelete = await listGoals(db2.adapter);
      expect(goalsAfterDelete.some((g) => g.id === targetGoalId)).toBe(false);

      // Switching account on Device 1 to user-2 wipes user-1's local rows
      remote.currentUserId = 'user-2';
      await syncWithCloud(db1.adapter, remote, 'user-2', 6000);
      expect(await getSyncMeta(db1.adapter, 'owner_user_id')).toBe('user-2');
      expect(await listGoals(db1.adapter)).toHaveLength(0);
    } finally {
      db1.raw.close();
      db2.raw.close();
    }
  });
});
