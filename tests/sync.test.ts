import { Database as BunSqlite } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import type { SQLCommand, SQLExecution, SQLRows, SQLValue, Store } from '../app.contract.d.ts';
import { ensureSeeded, createGoal, getOrCreateDaySchedule, listDayModes, listGoals, listHabits, saveKaizenReview, toggleHabitLog, updateBlockStatus } from '../src/db/repo.ts';
import { migrateDb, type DbAdapter } from '../src/db/sqlite.ts';
import {
  AuthError,
  PROJECT,
  SESSION,
  createSupabaseDb,
  normalizeSupabaseConfig,
  session,
  signInWithPassword,
  signOut,
} from '../src/supabase/auth.ts';
import { ensureUserSeeded } from '../src/db/repo.ts';
import { accountSources } from '../src/features/account/data.ts';
import { todaySources } from '../src/features/today/data.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SYNC_TABLES, TABLE_SPECS, remoteRowToSqliteParams, sqliteRowToRemote, type RemoteRow, type SyncTable } from '../src/sync/codec.ts';
import {
  clearLocalUserData,
  countPendingChanges,
  createPostgrestSyncClient,
  getSyncMeta,
  getTableCursor,
  pushPendingChanges,
  setTableCursors,
  syncWithCloud,
  tableCursorKey,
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

const NATURAL_KEY_TABLES: Partial<Record<SyncTable, readonly string[]>> = {
  day_instances: ['user_id', 'date_key'],
  habit_logs: ['user_id', 'habit_id', 'date_key'],
  kaizen_reviews: ['user_id', 'week_start_key'],
};

class InMemoryRemoteSync implements RemoteSyncClient {
  readonly tables = new Map<SyncTable, Map<string, RemoteRow>>();
  readonly pushOrder: SyncTable[] = [];
  readonly pullCalls: Array<{ table: SyncTable; sinceSyncSeq: number }> = [];
  currentUserId = 'user-1';
  private nextSeq = 1;

  private bucket(table: SyncTable): Map<string, RemoteRow> {
    let m = this.tables.get(table);
    if (!m) {
      m = new Map();
      this.tables.set(table, m);
    }
    return m;
  }

  private matchesColumns(a: RemoteRow, b: RemoteRow, cols: readonly string[]): boolean {
    return cols.every((c) => String(a[c] ?? '') === String(b[c] ?? ''));
  }

  /**
   * Simulate Postgres upsert with composite UNIQUE constraints, natural-key id preservation,
   * server-side LWW BEFORE UPDATE guard, and server-monotonic `sync_seq`.
   */
  upsertWithConflictTarget(table: SyncTable, rows: RemoteRow[], onConflict: string): void {
    const b = this.bucket(table);
    const naturalCols = NATURAL_KEY_TABLES[table];
    const conflictCols = onConflict.split(',').map((s) => s.trim());
    const usesNaturalConflict =
      naturalCols !== undefined &&
      naturalCols.length === conflictCols.length &&
      naturalCols.every((c) => conflictCols.includes(c));

    for (const rawRow of rows) {
      const row = structuredClone(rawRow);
      const id = String(row.id);

      let existingByNatural: RemoteRow | undefined;
      if (naturalCols) {
        existingByNatural = Array.from(b.values()).find((r) =>
          this.matchesColumns(r, row, naturalCols),
        );
      }
      const existingById = b.get(id);

      // Simulate Postgres 23505 when upserting with onConflict='id' onto a colliding composite UNIQUE key.
      if (naturalCols && !usesNaturalConflict && existingByNatural && String(existingByNatural.id) !== id) {
        const err = new Error(
          `duplicate key value violates unique constraint "${table}_${naturalCols.join('_')}_key" (23505)`,
        ) as Error & { code?: string };
        err.code = '23505';
        throw err;
      }

      const existing = usesNaturalConflict ? existingByNatural : existingById;
      if (existing) {
        const oldUpdatedAt = Number(existing.updated_at ?? 0);
        const newUpdatedAt = Number(row.updated_at ?? 0);
        // Server-side LWW BEFORE UPDATE guard: silently skip stale writes.
        if (newUpdatedAt < oldUpdatedAt) {
          continue;
        }
        // Preserve canonical primary key on composite natural-key tables.
        if (naturalCols) {
          row.id = String(existing.id);
        }
        row.sync_seq = this.nextSeq++;
        b.set(String(row.id), row);
      } else {
        row.sync_seq = this.nextSeq++;
        b.set(id, row);
      }
    }
  }

  async upsert(table: SyncTable, rows: RemoteRow[]): Promise<void> {
    this.pushOrder.push(table);
    const onConflict = TABLE_SPECS[table].remoteConflictTarget ?? 'id';
    this.upsertWithConflictTarget(table, rows, onConflict);
  }

  /** Helper to simulate another device writing directly to Postgres through the trigger. */
  putDirect(table: SyncTable, row: RemoteRow): RemoteRow {
    const onConflict = TABLE_SPECS[table].remoteConflictTarget ?? 'id';
    this.upsertWithConflictTarget(table, [row], onConflict);
    const b = this.bucket(table);
    const naturalCols = NATURAL_KEY_TABLES[table];
    if (naturalCols) {
      const found = Array.from(b.values()).find((r) => this.matchesColumns(r, row, naturalCols));
      if (found) return structuredClone(found);
    }
    return structuredClone(b.get(String(row.id))!);
  }

  async pull(table: SyncTable, sinceSyncSeq: number): Promise<RemoteRow[]> {
    this.pullCalls.push({ table, sinceSyncSeq });
    const b = this.bucket(table);
    return Array.from(b.values())
      .filter((r) => String(r.user_id) === this.currentUserId && Number(r.sync_seq ?? 0) > sinceSyncSeq)
      .sort((a, bRow) => Number(a.sync_seq ?? 0) - Number(bRow.sync_seq ?? 0))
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

  test('clears ended refresh tokens and enforces login-only seeding without signup', async () => {
    const store = createMemoryStore();
    globalThis.fetch = (async (url: unknown) => {
      const target = String(url);
      if (target.endsWith('/auth/v1/token?grant_type=refresh_token')) {
        return new Response(
          JSON.stringify({ error_code: 'refresh_token_not_found', msg: 'Expired' }),
          { status: 400 },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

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

  test('auth gate blocks signed-out reads/writes and ensures starter data is seeded only after login', async () => {
    const db = createMemoryDb();
    const store = createMemoryStore();
    const fakeStorage = {
      sqlite: {
        open: async () => ({
          execute: db.adapter.execute,
          query: db.adapter.query,
          transaction: db.adapter.transaction,
          close: async () => {},
        }),
      },
    } as unknown as Parameters<typeof accountSources.loadAccountView>[2];

    try {
      await migrateDb(db.adapter);

      // Signed-out loadAccountView returns loaded=true, signedIn=false and leaves DB completely empty.
      const loggedOut = await accountSources.loadAccountView(['en', 1000], store, fakeStorage);
      expect(loggedOut.loaded).toBe(true);
      expect(loggedOut.signedIn).toBe(false);
      expect(Number((await db.adapter.query('SELECT COUNT(*) FROM day_modes')).rows[0][0])).toBe(0);
      expect(Number((await db.adapter.query('SELECT COUNT(*) FROM goal_areas')).rows[0][0])).toBe(0);

      // Signed-out mutations are rejected cleanly.
      const blocked = await todaySources.toggleHabit(['h-1', '2026-12-16', true, 1000], store, fakeStorage);
      expect(blocked.ok).toBe(false);

      // First login seeds user-owned starter rows including 4 goal areas.
      const seededFirst = await ensureUserSeeded(db.adapter, 'user-1', 1500);
      expect(seededFirst).toBe(true);
      expect(Number((await db.adapter.query('SELECT COUNT(*) FROM goal_areas WHERE user_id = ?', ['user-1'])).rows[0][0])).toBe(4);
      expect(Number((await db.adapter.query('SELECT COUNT(*) FROM day_modes WHERE user_id = ?', ['user-1'])).rows[0][0])).toBe(2);
      expect(await ensureUserSeeded(db.adapter, 'user-1', 2000)).toBe(false);

      // Soft-deleting all goal_areas must NOT cause ensureUserSeeded to resurrect starter areas.
      await db.adapter.execute('UPDATE goal_areas SET deleted_at = 2100, updated_at = 2100');
      expect(await ensureUserSeeded(db.adapter, 'user-1', 2200)).toBe(false);
      expect(Number((await db.adapter.query('SELECT COUNT(*) FROM goal_areas WHERE deleted_at IS NULL')).rows[0][0])).toBe(0);
    } finally {
      db.raw.close();
    }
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
      expect(remote.pushOrder.indexOf('goal_areas')).toBeLessThan(
        remote.pushOrder.indexOf('goals'),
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
      remote.putDirect('goals', { ...firstGoal, title: 'Older Remote Edit', updated_at: 3000 });
      await db1.adapter.execute(
        `UPDATE goals SET title = 'Newer Local Edit', updated_at = 4000, sync_state = 'pending' WHERE id = ?`,
        [targetGoalId],
      );

      // Pull sees remote 3000 but keeps local 4000; push sends 4000 to remote and advances sync_seq.
      await syncWithCloud(db1.adapter, remote, 'user-1', 4500);
      const goalsAfterLww = await listGoals(db1.adapter);
      expect(goalsAfterLww.find((g) => g.id === targetGoalId)?.title).toBe('Newer Local Edit');
      expect(remote.tables.get('goals')!.get(targetGoalId)?.title).toBe('Newer Local Edit');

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
      expect(await getSyncMeta(db1.adapter, 'last_pulled_seq')).toBe('0');
      expect(await getTableCursor(db1.adapter, 'goals')).toBe(0);
      expect(await getTableCursor(db1.adapter, 'day_modes')).toBe(0);
      expect(await listGoals(db1.adapter)).toHaveLength(0);
    } finally {
      db1.raw.close();
      db2.raw.close();
    }
  });

  test('JD-01: resolves natural-key collisions on day_instances, habit_logs, and kaizen_reviews without 23505', async () => {
    const db1 = createMemoryDb();
    const db2 = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db1.adapter);
      await migrateDb(db2.adapter);

      // Device 1 initializes an account with starter data + habits first
      await ensureSeeded(db1.adapter, 1000);
      await syncWithCloud(db1.adapter, remote, 'user-1', 1100);
      const habits1 = await listHabits(db1.adapter);
      const habitId = habits1[0].id;

      // Remote already has rows with DIFFERENT UUIDs for all three natural-key tables
      remote.putDirect('day_instances', {
        id: 'di-remote',
        user_id: 'user-1',
        date_key: '2026-12-16',
        mode_id: null,
        shutdown_minute: 1140,
        shutdown_completed_at: null,
        reflection_note: 'remote',
        updated_at: 2000,
        deleted_at: null,
      });
      // Verify onConflict='id' would indeed fail with 23505 on composite unique constraint
      expect(() =>
        remote.upsertWithConflictTarget(
          'day_instances',
          [
            {
              id: 'di-local-clash',
              user_id: 'user-1',
              date_key: '2026-12-16',
              mode_id: null,
              shutdown_minute: 1140,
              shutdown_completed_at: null,
              reflection_note: 'local',
              updated_at: 3000,
              deleted_at: null,
            },
          ],
          'id',
        ),
      ).toThrow(/23505/);

      remote.putDirect('habit_logs', {
        id: 'hl-remote',
        user_id: 'user-1',
        habit_id: habitId,
        date_key: '2026-12-16',
        completed: false,
        updated_at: 1500,
        deleted_at: null,
      });
      remote.putDirect('kaizen_reviews', {
        id: 'kr-remote',
        user_id: 'user-1',
        week_start_key: '2026-12-14',
        keep_note: 'remote older',
        adjust_note: '',
        completed_at: 1500,
        updated_at: 1500,
        deleted_at: null,
      });

      // Local Device 1 creates newer rows with independent UUIDs (older day_instance than remote 2000)
      await db1.adapter.execute(
        `INSERT INTO day_instances (id, user_id, date_key, mode_id, shutdown_minute, shutdown_completed_at, reflection_note, updated_at, deleted_at, sync_state)
         VALUES ('di-local-older', 'user-1', '2026-12-16', NULL, 1140, NULL, 'local older', 1800, NULL, 'pending')`,
      );
      await toggleHabitLog(db1.adapter, habitId, '2026-12-16', true, 3000, () => 'hl-local-newer', 'user-1');
      await saveKaizenReview(db1.adapter, '2026-12-14', 'local newer', 'trim', 3000, () => 'kr-local-newer', 'user-1');

      await syncWithCloud(db1.adapter, remote, 'user-1', 3500);

      // Older local day_instance was replaced by canonical remote row
      const diRow = await db1.adapter.query(
        `SELECT id, reflection_note, sync_state FROM day_instances WHERE date_key = '2026-12-16'`,
      );
      expect(diRow.rows).toHaveLength(1);
      expect(String(diRow.rows[0][0])).toBe('di-remote');
      expect(String(diRow.rows[0][1])).toBe('remote');
      expect(String(diRow.rows[0][2])).toBe('synced');

      // Newer local habit_log & kaizen_review were re-keyed to canonical remote IDs and pushed cleanly
      const hlLocal = await db1.adapter.query(
        `SELECT id, completed, sync_state FROM habit_logs WHERE habit_id = ? AND date_key = '2026-12-16'`,
        [habitId],
      );
      expect(hlLocal.rows).toHaveLength(1);
      expect(String(hlLocal.rows[0][0])).toBe('hl-remote');
      expect(Number(hlLocal.rows[0][1])).toBe(1);
      expect(String(hlLocal.rows[0][2])).toBe('synced');
      expect(remote.tables.get('habit_logs')!.get('hl-remote')?.completed).toBe(true);

      const krLocal = await db1.adapter.query(
        `SELECT id, keep_note, sync_state FROM kaizen_reviews WHERE week_start_key = '2026-12-14'`,
      );
      expect(krLocal.rows).toHaveLength(1);
      expect(String(krLocal.rows[0][0])).toBe('kr-remote');
      expect(String(krLocal.rows[0][1])).toBe('local newer');
      expect(String(krLocal.rows[0][2])).toBe('synced');
      expect(remote.tables.get('kaizen_reviews')!.get('kr-remote')?.keep_note).toBe('local newer');

      // Device 2 pulls everything cleanly with matching canonical IDs
      await syncWithCloud(db2.adapter, remote, 'user-1', 3600);
      const krDb2 = await db2.adapter.query(`SELECT id, keep_note FROM kaizen_reviews`);
      expect(krDb2.rows).toHaveLength(1);
      expect(String(krDb2.rows[0][0])).toBe('kr-remote');
      expect(String(krDb2.rows[0][1])).toBe('local newer');
    } finally {
      db1.raw.close();
      db2.raw.close();
    }
  });

  test('JD-02: stale offline edit cannot overwrite newer remote row or regress remote updated_at', async () => {
    const db1 = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db1.adapter);
      await ensureSeeded(db1.adapter, 1000);
      await syncWithCloud(db1.adapter, remote, 'user-1', 1100);

      const firstGoal = Array.from(remote.tables.get('goals')!.values())[0];
      const goalId = String(firstGoal.id);

      // Remote gets a newer edit at t=5000
      remote.putDirect('goals', { ...firstGoal, title: 'Remote v5000', updated_at: 5000 });

      // Direct server-side LWW guard check: stale upsert (t=2000) is silently ignored
      remote.upsertWithConflictTarget(
        'goals',
        [{ ...firstGoal, title: 'Stale v2000', updated_at: 2000 }],
        'id',
      );
      expect(remote.tables.get('goals')!.get(goalId)?.title).toBe('Remote v5000');
      expect(remote.tables.get('goals')!.get(goalId)?.updated_at).toBe(5000);

      // Client also has a stale offline edit at t=2000 -> pull-before-push adopts remote v5000
      await db1.adapter.execute(
        `UPDATE goals SET title = 'Offline Stale v2000', updated_at = 2000, sync_state = 'pending' WHERE id = ?`,
        [goalId],
      );
      await syncWithCloud(db1.adapter, remote, 'user-1', 6000);

      expect(remote.tables.get('goals')!.get(goalId)?.title).toBe('Remote v5000');
      expect(remote.tables.get('goals')!.get(goalId)?.updated_at).toBe(5000);
      const localGoal = (await listGoals(db1.adapter)).find((g) => g.id === goalId);
      expect(localGoal?.title).toBe('Remote v5000');
      expect(localGoal?.updated_at).toBe(5000);
      expect(localGoal?.sync_state).toBe('synced');
    } finally {
      db1.raw.close();
    }
  });

  test('JD-03: sync_seq pulls earlier offline edits and PostgREST client paginates past 1,000 rows', async () => {
    const dbA = createMemoryDb();
    const dbB = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(dbA.adapter);
      await migrateDb(dbB.adapter);

      // Device A creates an offline goal with client timestamp T1 = 1000 (not yet synced)
      await dbA.adapter.execute(
        `INSERT INTO goals (id, user_id, title, area, target_unit, weekly_target, archived, updated_at, deleted_at, sync_state)
         VALUES ('g-offline-a', 'user-1', 'Offline T1', 'study', 'minutes', 60, 0, 1000, NULL, 'pending')`,
      );

      // Device B creates and syncs a goal with newer client timestamp T2 = 2000 first
      await dbB.adapter.execute(
        `INSERT INTO goals (id, user_id, title, area, target_unit, weekly_target, archived, updated_at, deleted_at, sync_state)
         VALUES ('g-online-b', 'user-1', 'Online T2', 'work', 'minutes', 120, 0, 2000, NULL, 'pending')`,
      );
      await syncWithCloud(dbB.adapter, remote, 'user-1', 2100);
      expect(await getTableCursor(dbB.adapter, 'goals')).toBeGreaterThan(0);

      // Now Device A syncs its earlier T1=1000 edit -> gets a higher server sync_seq!
      await syncWithCloud(dbA.adapter, remote, 'user-1', 2500);

      // Device B syncs again -> MUST pull Device A's T1=1000 edit despite updated_at < 2000
      await syncWithCloud(dbB.adapter, remote, 'user-1', 2600);
      const goalsOnB = await listGoals(dbB.adapter);
      expect(goalsOnB.some((g) => g.id === 'g-offline-a' && g.title === 'Offline T1')).toBe(true);
      expect(goalsOnB.some((g) => g.id === 'g-online-b')).toBe(true);

      // Verify createPostgrestSyncClient uses composite onConflict and keyset cursor pagination > 1,000 rows
      const totalRows = 2350;
      const dataset = Array.from({ length: totalRows }, (_, i) => ({
        id: `row-${i + 1}`,
        sync_seq: i + 1,
        updated_at: 1000 + i,
      }));
      const upsertTargets: Array<{ table: string; onConflict: string }> = [];
      const limitCalls: Array<{ table: string; gtCol: string; gtVal: number; orderCol: string; asc: boolean; limit: number }> = [];

      const fakePostgrest = {
        from(table: string) {
          return {
            async upsert(_rows: RemoteRow[], opts: { onConflict: string }) {
              upsertTargets.push({ table, onConflict: opts.onConflict });
              return { error: null };
            },
            select() {
              let gtCol = '';
              let gtVal = 0;
              let orderCol = '';
              let asc = true;
              const builder = {
                gt(col: string, val: number) {
                  gtCol = col;
                  gtVal = val;
                  return builder;
                },
                order(col: string, opts: { ascending: boolean }) {
                  orderCol = col;
                  asc = opts.ascending;
                  return builder;
                },
                async limit(n: number) {
                  limitCalls.push({ table, gtCol, gtVal, orderCol, asc, limit: n });
                  const filtered = dataset
                    .filter((r) => r.sync_seq > gtVal)
                    .sort((a, b) => a.sync_seq - b.sync_seq);
                  return { data: filtered.slice(0, n), error: null };
                },
              };
              return builder;
            },
          };
        },
      };

      const pgClient = createPostgrestSyncClient(fakePostgrest as never);
      await pgClient.upsert('day_instances', [{ id: 'x' }]);
      await pgClient.upsert('habit_logs', [{ id: 'y' }]);
      await pgClient.upsert('kaizen_reviews', [{ id: 'z' }]);
      await pgClient.upsert('goals', [{ id: 'g' }]);
      expect(upsertTargets).toEqual([
        { table: 'day_instances', onConflict: 'user_id,date_key' },
        { table: 'habit_logs', onConflict: 'user_id,habit_id,date_key' },
        { table: 'kaizen_reviews', onConflict: 'user_id,week_start_key' },
        { table: 'goals', onConflict: 'id' },
      ]);

      const pulledAll = await pgClient.pull('day_blocks', 0);
      expect(pulledAll).toHaveLength(totalRows);
      expect(limitCalls).toEqual([
        { table: 'day_blocks', gtCol: 'sync_seq', gtVal: 0, orderCol: 'sync_seq', asc: true, limit: 1000 },
        { table: 'day_blocks', gtCol: 'sync_seq', gtVal: 1000, orderCol: 'sync_seq', asc: true, limit: 1000 },
        { table: 'day_blocks', gtCol: 'sync_seq', gtVal: 2000, orderCol: 'sync_seq', asc: true, limit: 1000 },
        { table: 'day_blocks', gtCol: 'sync_seq', gtVal: 2350, orderCol: 'sync_seq', asc: true, limit: 1000 },
      ]);
    } finally {
      dbA.raw.close();
      dbB.raw.close();
    }
  });

  test('JD-03a: per-table cursors isolate concurrent writes between table pulls without data loss', async () => {
    const db1 = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db1.adapter);

      // Seed initial day_mode with sync_seq = 1
      remote.putDirect('day_modes', {
        id: 'mode-1',
        user_id: 'user-1',
        name: 'Initial Mode',
        shutdown_minute: 1140,
        weekdays: [1, 2, 3, 4, 5],
        is_default: true,
        sort_order: 0,
        updated_at: 1000,
        deleted_at: null,
      });

      // Intercept remote.pull so Device 2 writes day_modes (seq 20) and habits (seq 22)
      // right after Device 1 finishes pulling day_modes and before it pulls habits.
      let injected = false;
      const interceptingRemote: RemoteSyncClient = {
        upsert: (table, rows) => remote.upsert(table, rows),
        async pull(table, sinceSyncSeq) {
          const rows = await remote.pull(table, sinceSyncSeq);
          if (table === 'day_modes' && !injected) {
            injected = true;
            // Bump sequence so injected rows land strictly at sync_seq 20 and 22.
            const dmBucket = remote.tables.get('day_modes')!;
            dmBucket.set('mode-2', {
              id: 'mode-2',
              user_id: 'user-1',
              name: 'Concurrent Mode',
              shutdown_minute: 1080,
              weekdays: [6, 7],
              is_default: false,
              sort_order: 1,
              updated_at: 2000,
              deleted_at: null,
              sync_seq: 20,
            });
            const hBucket = new Map<string, RemoteRow>();
            hBucket.set('habit-22', {
              id: 'habit-22',
              user_id: 'user-1',
              title: 'Evening Walk',
              weekly_target_days: 5,
              sort_order: 0,
              archived: false,
              updated_at: 2200,
              deleted_at: null,
              sync_seq: 22,
            });
            remote.tables.set('habits', hBucket);
          }
          return rows;
        },
      };

      await syncWithCloud(db1.adapter, interceptingRemote, 'user-1', 2500);

      // day_modes cursor must stay below 20 while habits advances to 22.
      expect(await getTableCursor(db1.adapter, 'day_modes')).toBe(1);
      expect(await getTableCursor(db1.adapter, 'habits')).toBe(22);
      expect((await listDayModes(db1.adapter)).some((m) => m.id === 'mode-2')).toBe(false);
      expect((await listHabits(db1.adapter)).some((h) => h.id === 'habit-22')).toBe(true);

      // Next sync MUST pull day_modes seq=20 and advance day_modes cursor to 20.
      await syncWithCloud(db1.adapter, remote, 'user-1', 3000);
      expect((await listDayModes(db1.adapter)).some((m) => m.id === 'mode-2')).toBe(true);
      expect(await getTableCursor(db1.adapter, 'day_modes')).toBe(20);
      expect(await getSyncMeta(db1.adapter, tableCursorKey('habits'))).toBe('22');

      // Also verify the guest_pristine prefetch path preserves per-table cursors.
      const db2 = createMemoryDb();
      try {
        await migrateDb(db2.adapter);
        await ensureSeeded(db2.adapter, 1000);
        let pristineInjected = false;
        const pristineRemote: RemoteSyncClient = {
          upsert: (table, rows) => remote.upsert(table, rows),
          async pull(table, sinceSyncSeq) {
            const rows = await remote.pull(table, sinceSyncSeq);
            if (table === 'day_modes' && !pristineInjected) {
              pristineInjected = true;
              remote.tables.get('day_modes')!.set('mode-3', {
                id: 'mode-3',
                user_id: 'user-1',
                name: 'Pristine Concurrent Mode',
                shutdown_minute: 1020,
                weekdays: [1],
                is_default: false,
                sort_order: 2,
                updated_at: 3500,
                deleted_at: null,
                sync_seq: 30,
              });
              remote.tables.get('habits')!.set('habit-32', {
                id: 'habit-32',
                user_id: 'user-1',
                title: 'Morning Stretch',
                weekly_target_days: 4,
                sort_order: 1,
                archived: false,
                updated_at: 3600,
                deleted_at: null,
                sync_seq: 32,
              });
            }
            return rows;
          },
        };

        await syncWithCloud(db2.adapter, pristineRemote, 'user-1', 4000);
        expect(await getTableCursor(db2.adapter, 'day_modes')).toBe(20);
        expect(await getTableCursor(db2.adapter, 'habits')).toBe(32);

        await syncWithCloud(db2.adapter, remote, 'user-1', 4500);
        expect((await listDayModes(db2.adapter)).some((m) => m.id === 'mode-3')).toBe(true);
        expect(await getTableCursor(db2.adapter, 'day_modes')).toBe(30);
      } finally {
        db2.raw.close();
      }
    } finally {
      db1.raw.close();
    }
  });

  test('JD-03b: keyset cursor pagination survives PostgREST max-rows cap and mid-pull mutation', async () => {
    const totalRows = 2350;
    const serverMaxRows = 400;
    const dataset = Array.from({ length: totalRows }, (_, i) => ({
      id: `row-${i + 1}`,
      sync_seq: i + 1,
      updated_at: 1000 + i,
    }));
    let mutated = false;

    const fakePostgrest = {
      from() {
        return {
          select() {
            let gtVal = 0;
            const builder = {
              gt(_col: string, val: number) {
                gtVal = val;
                return builder;
              },
              order() {
                return builder;
              },
              async limit(n: number) {
                const effectiveLimit = Math.min(n, serverMaxRows);
                const page = dataset
                  .filter((r) => r.sync_seq > gtVal)
                  .sort((a, b) => a.sync_seq - b.sync_seq)
                  .slice(0, effectiveLimit)
                  .map((r) => ({ ...r }));

                // After page 1 is read, mutate row-5 to move to the tail (sync_seq = 2351).
                if (!mutated) {
                  mutated = true;
                  const row5 = dataset.find((r) => r.id === 'row-5')!;
                  row5.sync_seq = totalRows + 1;
                  row5.updated_at = 9999;
                }

                return { data: page, error: null };
              },
            };
            return builder;
          },
        };
      },
    };

    const pgClient = createPostgrestSyncClient(fakePostgrest as never);
    const pulled = await pgClient.pull('day_blocks', 0);

    const uniqueIds = new Set(pulled.map((r) => String(r.id)));
    expect(uniqueIds.size).toBe(totalRows);
    for (let i = 1; i <= totalRows; i += 1) {
      expect(uniqueIds.has(`row-${i}`)).toBe(true);
    }

    const latestRow5 = pulled.filter((r) => r.id === 'row-5').at(-1);
    expect(latestRow5?.sync_seq).toBe(totalRows + 1);
    expect(latestRow5?.updated_at).toBe(9999);

    // Non-advancing cursor fails loudly instead of looping infinitely.
    const stuckPostgrest = {
      from() {
        return {
          select() {
            const builder = {
              gt() {
                return builder;
              },
              order() {
                return builder;
              },
              async limit() {
                return { data: [{ id: 'stuck', sync_seq: 5 }], error: null };
              },
            };
            return builder;
          },
        };
      },
    };
    const stuckClient = createPostgrestSyncClient(stuckPostgrest as never);
    await expect(stuckClient.pull('goals', 5)).rejects.toThrow(/cursor did not advance/);
  });

  test('JD-03c: migration serializes sync_seq per user with advisory lock and drops redundant default', () => {
    const sqlPath = join(
      import.meta.dir,
      '..',
      'supabase',
      'migrations',
      '20261218000001_fix_sync_conflicts_and_watermark.sql',
    );
    const sql = readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('hashtextextended');
    expect(sql).toContain('drop default');
    expect(sql).toContain('return null');
    expect(sql).toContain('security invoker');
    expect(sql).toContain("set search_path = ''");
    expect(sql.indexOf('return null')).toBeLessThan(sql.indexOf('pg_advisory_xact_lock'));
    expect(sql.indexOf('pg_advisory_xact_lock')).toBeLessThan(
      sql.indexOf("new.sync_seq := pg_catalog.nextval"),
    );
  });

  test('JD-04: pristine second device with auto-seeded starter data and today schedule creates zero duplicates', async () => {
    const db1 = createMemoryDb();
    const db2 = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db1.adapter);
      await migrateDb(db2.adapter);

      // Device 1 initializes an account and syncs its starter data + today schedule
      await ensureSeeded(db1.adapter, 1000);
      await getOrCreateDaySchedule(db1.adapter, '2026-12-16', 1100);
      const r1 = await syncWithCloud(db1.adapter, remote, 'user-1', 1200);
      expect(r1.pushed).toBeGreaterThan(0);

      const expectedModes = (await listDayModes(db1.adapter)).length;
      const expectedGoals = (await listGoals(db1.adapter)).length;
      const expectedHabits = (await listHabits(db1.adapter)).length;
      const expectedBlocks = Number(
        (await db1.adapter.query('SELECT COUNT(*) FROM day_blocks')).rows[0][0],
      );

      // Fresh Device 2 opens the app (auto-seeds + materializes today) without any user edits
      await ensureSeeded(db2.adapter, 2000);
      await getOrCreateDaySchedule(db2.adapter, '2026-12-16', 2100);
      expect(await getSyncMeta(db2.adapter, 'guest_pristine')).toBe('1');

      // Device 2 signs into existing cloud account -> replaces pristine guest rows, pushes NOTHING
      const r2 = await syncWithCloud(db2.adapter, remote, 'user-1', 2200);
      expect(r2.pushed).toBe(0);
      expect(r2.pendingRemaining).toBe(0);
      expect(await getSyncMeta(db2.adapter, 'guest_pristine')).toBe('0');
      expect(await getSyncMeta(db2.adapter, 'owner_user_id')).toBe('user-1');

      expect(await listDayModes(db2.adapter)).toHaveLength(expectedModes);
      expect(await listGoals(db2.adapter)).toHaveLength(expectedGoals);
      expect(await listHabits(db2.adapter)).toHaveLength(expectedHabits);
      const blocksOnDb2 = Number(
        (await db2.adapter.query('SELECT COUNT(*) FROM day_blocks')).rows[0][0],
      );
      expect(blocksOnDb2).toBe(expectedBlocks);

      // Remote still has exact same row counts (zero duplicates pushed)
      expect(remote.tables.get('day_modes')!.size).toBe(expectedModes);
      expect(remote.tables.get('goals')!.size).toBe(expectedGoals);
      expect(remote.tables.get('habits')!.size).toBe(expectedHabits);
      expect(remote.tables.get('day_blocks')!.size).toBe(expectedBlocks);
    } finally {
      db1.raw.close();
      db2.raw.close();
    }
  });

  test('JD-S1: codec truncates fractional floating-point timestamps to safe integers for Postgres bigint columns', () => {
    const remoteDayInstance = sqliteRowToRemote(
      'day_instances',
      [
        'day-1',
        null,
        '2026-12-18',
        'mode-1',
        1140.9,
        1797729215123.75,
        'Done',
        1797729215456.4258,
        1797729215999.99,
      ],
      'user-1',
    );
    expect(remoteDayInstance.shutdown_minute).toBe(1140);
    expect(remoteDayInstance.shutdown_completed_at).toBe(1797729215123);
    expect(remoteDayInstance.updated_at).toBe(1797729215456);
    expect(remoteDayInstance.deleted_at).toBe(1797729215999);
    expect(Number.isSafeInteger(remoteDayInstance.updated_at)).toBe(true);
    expect(Number.isSafeInteger(remoteDayInstance.deleted_at)).toBe(true);

    const sqliteParams = remoteRowToSqliteParams('kaizen_reviews', {
      id: 'kr-1',
      user_id: 'user-1',
      week_start_key: '2026-12-14',
      keep_note: 'keep',
      adjust_note: 'adjust',
      completed_at: 1797729215000.6,
      updated_at: 1797729215001.8,
      deleted_at: null,
    });
    expect(sqliteParams[5]).toBe(1797729215000);
    expect(sqliteParams[6]).toBe(1797729215001);
    expect(sqliteParams[7]).toBeNull();

    expect(() =>
      sqliteRowToRemote(
        'day_instances',
        ['day-2', null, '2026-12-19', null, 1140, null, '', Number.NaN, null],
        'user-1',
      ),
    ).toThrow('Invalid integer value');
  });

  test('JD-S4: clearLocalUserData wipes user data, resets cursors, and preserves subsequent guest edits for next user', async () => {
    const db = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db.adapter);
      await ensureSeeded(db.adapter, 1000);
      await getOrCreateDaySchedule(db.adapter, '2026-12-16', 1100);
      await syncWithCloud(db.adapter, remote, 'user-1', 1200);
      expect(await getSyncMeta(db.adapter, 'owner_user_id')).toBe('user-1');
      expect(await getTableCursor(db.adapter, 'goals')).toBeGreaterThan(0);

      // Sign-out wipes local user data & ownership metadata.
      await clearLocalUserData(db.adapter);
      expect(await getSyncMeta(db.adapter, 'owner_user_id')).toBeNull();
      expect(await getSyncMeta(db.adapter, 'guest_pristine')).toBeNull();
      expect(await getSyncMeta(db.adapter, 'last_synced_at')).toBe('0');
      expect(await getTableCursor(db.adapter, 'goals')).toBe(0);
      expect(await listGoals(db.adapter)).toHaveLength(0);
      expect(await listDayModes(db.adapter)).toHaveLength(0);

      // Next guest session can seed cleanly and record offline edits.
      expect(await ensureSeeded(db.adapter, 2000)).toBe(true);
      await db.adapter.execute(
        `INSERT INTO habits (id, user_id, title, weekly_target_days, sort_order, archived, updated_at, deleted_at, sync_state)
         VALUES ('guest-habit', NULL, 'Offline Stretch', 5, 99, 0, 2100, NULL, 'pending')`,
      );
      await db.adapter.execute(
        `INSERT INTO sync_meta (key, value) VALUES ('guest_pristine', '0')
         ON CONFLICT(key) DO UPDATE SET value = '0'`,
      );

      // When user-2 signs in, user-2 claims the guest offline edit instead of wiping it.
      remote.currentUserId = 'user-2';
      await syncWithCloud(db.adapter, remote, 'user-2', 2200);
      expect(await getSyncMeta(db.adapter, 'owner_user_id')).toBe('user-2');
      expect((await listHabits(db.adapter)).some((h) => h.id === 'guest-habit')).toBe(true);
    } finally {
      db.raw.close();
    }
  });

  test('dirty guest on second device prunes untouched starter rows and pushes only genuine edits', async () => {
    const db1 = createMemoryDb();
    const db2 = createMemoryDb();
    const remote = new InMemoryRemoteSync();

    try {
      await migrateDb(db1.adapter);
      await migrateDb(db2.adapter);

      // Device 1 sets up cloud account.
      await ensureSeeded(db1.adapter, 1000);
      await getOrCreateDaySchedule(db1.adapter, '2026-12-16', 1100);
      await syncWithCloud(db1.adapter, remote, 'user-1', 1200);

      const expectedAreas = remote.tables.get('goal_areas')!.size;
      const expectedModes = remote.tables.get('day_modes')!.size;
      const expectedGoals = remote.tables.get('goals')!.size;
      const expectedHabits = remote.tables.get('habits')!.size;
      const expectedBlocks = remote.tables.get('day_blocks')!.size;

      // Device 2 opens offline (auto-seeds + materializes today) and adds 1 custom goal.
      await ensureSeeded(db2.adapter, 2000);
      await getOrCreateDaySchedule(db2.adapter, '2026-12-16', 2100);
      const customGoal = await createGoal(
        db2.adapter,
        { title: 'Offline Custom Goal', area: 'personal', targetUnit: 'sessions', weeklyTarget: 3 },
        2200,
      );

      // Signing into user-1 prunes untouched starter rows and pushes only the custom goal
      // plus its referenced goal_areas row so the Postgres FK remains valid.
      const report = await syncWithCloud(db2.adapter, remote, 'user-1', 2300);
      expect(report.pushed).toBe(2);
      expect(report.pendingRemaining).toBe(0);
      // Name-based reconciliation deduplicates the kept Personal area into the remote row (zero duplicate areas).
      expect(remote.tables.get('goal_areas')!.size).toBe(expectedAreas);
      expect(remote.tables.get('day_modes')!.size).toBe(expectedModes);
      expect(remote.tables.get('goals')!.size).toBe(expectedGoals + 1);
      expect(remote.tables.get('goals')!.has(customGoal.id)).toBe(true);
      expect(remote.tables.get('habits')!.size).toBe(expectedHabits);
      expect(remote.tables.get('day_blocks')!.size).toBe(expectedBlocks);
    } finally {
      db1.raw.close();
      db2.raw.close();
    }
  });

  test('setTableCursors is monotonic and never regresses a higher existing cursor', async () => {
    const db = createMemoryDb();
    try {
      await migrateDb(db.adapter);
      const high = {
        goal_areas: 4,
        day_modes: 10,
        goals: 25,
        block_templates: 5,
        mode_blocks: 3,
        day_instances: 5,
        day_blocks: 12,
        habits: 6,
        habit_logs: 7,
        kaizen_reviews: 8,
      };
      await setTableCursors(db.adapter, high);
      await setTableCursors(db.adapter, { ...high, goals: 5, day_blocks: 1 });
      expect(await getTableCursor(db.adapter, 'goals')).toBe(25);
      expect(await getTableCursor(db.adapter, 'day_blocks')).toBe(12);
    } finally {
      db.raw.close();
    }
  });

  test('normalizeSupabaseConfig trims whitespace, strips trailing slashes, and guards empty strings', () => {
    expect(normalizeSupabaseConfig('  https://demo.supabase.co///  ', '  sb-key  ')).toEqual({
      project: 'https://demo.supabase.co',
      key: 'sb-key',
    });
    expect(normalizeSupabaseConfig('   ', '')).toEqual({
      project: 'http://127.0.0.1:54321',
      key: 'anon-key',
    });
  });

  test('additive Postgres migration creates missing FK indexes and tightens sync_seq grant', () => {
    const sql = readFileSync(
      join(import.meta.dir, '..', 'supabase', 'migrations', '20261219000001_add_fk_indexes_and_tighten_seq_grant.sql'),
      'utf8',
    ).toLowerCase();
    expect(sql).toContain('idx_mode_blocks_goal');
    expect(sql).toContain('idx_day_instances_mode');
    expect(sql).toContain('idx_day_blocks_goal');
    expect(sql).toContain('idx_habit_logs_habit');
    expect(sql).toContain('revoke select on sequence public.sync_seq from authenticated');
  });

  test('v4 sync codec removes goal_milestones, round-trips target_date/completed_at/color', () => {
    expect(SYNC_TABLES).not.toContain('goal_milestones' as never);
    expect(TABLE_SPECS.goals.sqliteColumns).toContain('target_date');
    expect(TABLE_SPECS.goals.sqliteColumns).toContain('completed_at');
    expect(TABLE_SPECS.goals.sqliteColumns).toContain('sort_order');
    expect(TABLE_SPECS.goals.sqliteColumns).not.toContain('has_milestones');
    expect(TABLE_SPECS.block_templates.sqliteColumns).toContain('color');
    expect(TABLE_SPECS.mode_blocks.sqliteColumns).toContain('color');
    expect(TABLE_SPECS.day_blocks.sqliteColumns).toContain('color');

    const remoteGoal = sqliteRowToRemote(
      'goals',
      ['g-1', null, 'Workout App', 'a-1', 'Work', 'minutes', 300, '2027-01-15', 1700000000000, 2, 0, 1000, null],
      'user-1',
    );
    expect(remoteGoal.target_date).toBe('2027-01-15');
    expect(remoteGoal.completed_at).toBe(1700000000000);
    expect(remoteGoal.sort_order).toBe(2);
    const backGoal = remoteRowToSqliteParams('goals', remoteGoal);
    expect(backGoal[TABLE_SPECS.goals.sqliteColumns.indexOf('target_date')]).toBe('2027-01-15');
    expect(backGoal[TABLE_SPECS.goals.sqliteColumns.indexOf('completed_at')]).toBe(1700000000000);
    expect(backGoal[TABLE_SPECS.goals.sqliteColumns.indexOf('sort_order')]).toBe(2);
    const fallbackSort = remoteRowToSqliteParams('goals', { ...remoteGoal, sort_order: undefined });
    expect(fallbackSort[TABLE_SPECS.goals.sqliteColumns.indexOf('sort_order')]).toBe(0);
  });

  test('v5 Postgres migration adds goals.sort_order with index and backfill', () => {
    const sql = readFileSync(
      join(import.meta.dir, '..', 'supabase', 'migrations', '20261227150556_v5_goal_sort_order.sql'),
      'utf8',
    ).toLowerCase();
    expect(sql).toContain('add column if not exists sort_order integer not null default 0');
    expect(sql).toContain('idx_goals_user_sort');
    expect(sql).toContain('row_number() over');
  });

  test('v4 Postgres migration drops goal_milestones, adds SMART goal columns, block color checks, and security invoker triggers', () => {
    const sql = readFileSync(
      join(import.meta.dir, '..', 'supabase', 'migrations', '20261227014301_v4_smart_goals_and_block_colors.sql'),
      'utf8',
    ).toLowerCase();
    expect(sql).toContain('drop table if exists public.goal_milestones cascade');
    expect(sql).toContain('drop column if exists has_milestones');
    expect(sql).toContain('add column if not exists target_date text null');
    expect(sql).toContain('add column if not exists completed_at bigint null');
    expect(sql).toContain('goals_target_date_format');
    expect(sql).toContain('block_templates_color_check');
    expect(sql).toContain('mode_blocks_color_check');
    expect(sql).toContain('day_blocks_color_check');
    expect(sql).toContain('security invoker');
    expect(sql).toContain('time block');
  });

  test('v2 Postgres migration configures goal_areas RLS, sync trigger, soft-delete guard, and milestone due_date', () => {
    const sql = readFileSync(
      join(import.meta.dir, '..', 'supabase', 'migrations', '20261221225843_v2_goal_areas_and_milestone_due_date.sql'),
      'utf8',
    ).toLowerCase();
    expect(sql).toContain('create table if not exists public.goal_areas');
    expect(sql).toContain('alter table public.goal_areas enable row level security');
    expect(sql).toContain('to authenticated');
    expect(sql).toContain('goal_areas_sync_before_write');
    expect(sql).toContain('kaizen_sync_before_write');
    expect(sql).toContain('kaizen_prevent_used_area_delete');
    expect(sql).toContain('goal_areas_z_prevent_used_delete');
    expect(sql).toContain('security invoker');
    expect(sql).toContain('references public.goal_areas(id) on delete restrict');
    expect(sql).toContain('add column if not exists due_date text null');
  });

  test('regression: offline fallback schedule stays unowned so first sync prunes cleanly without leaking', async () => {
    const db1 = createMemoryDb();
    const db2 = createMemoryDb();
    const remote = new InMemoryRemoteSync();
    try {
      await migrateDb(db1.adapter);
      await migrateDb(db2.adapter);

      // Device 1 establishes real cloud account.
      await ensureUserSeeded(db1.adapter, 'user-1', 1000);
      await getOrCreateDaySchedule(db1.adapter, '2026-12-16', 1100, undefined, 'user-1');
      await syncWithCloud(db1.adapter, remote, 'user-1', 1200);
      const expectedModes = remote.tables.get('day_modes')!.size;
      const expectedBlocks = remote.tables.get('day_blocks')!.size;
      const expectedGoals = remote.tables.get('goals')!.size;

      // Device 2 hits offline login fallback (markFallbackPristine=true), opens Today, then creates 1 custom goal.
      await ensureUserSeeded(db2.adapter, 'user-1', 2000, undefined, true);
      const fallbackDay = await getOrCreateDaySchedule(db2.adapter, '2026-12-16', 2100, undefined, 'user-1');
      expect(fallbackDay.instance.user_id).toBeNull();
      expect(fallbackDay.blocks.every((b) => b.user_id === null)).toBe(true);

      await createGoal(
        db2.adapter,
        { title: 'Offline Real Edit', area: 'personal', targetUnit: 'sessions', weeklyTarget: 2 },
        2200,
      );

      // Materializing another date AFTER guest_pristine flipped to '0' (still before first sync)
      // must also stay unowned so pruneUntouchedSeedRows cleans it up cleanly.
      const fallbackNextDay = await getOrCreateDaySchedule(db2.adapter, '2026-12-17', 2250, undefined, 'user-1');
      expect(fallbackNextDay.instance.user_id).toBeNull();
      expect(fallbackNextDay.blocks.every((b) => b.user_id === null)).toBe(true);

      // Next online sync prunes ALL untouched fallback rows and pushes ONLY the custom goal + its reconciled area.
      const report = await syncWithCloud(db2.adapter, remote, 'user-1', 2300);
      expect(report.pushed).toBe(2);
      expect(remote.tables.get('day_modes')!.size).toBe(expectedModes);
      expect(remote.tables.get('day_blocks')!.size).toBe(expectedBlocks);
      expect(remote.tables.get('goals')!.size).toBe(expectedGoals + 1);
    } finally {
      db1.raw.close();
      db2.raw.close();
    }
  });

  test('regression: offline login fallback wipes prior user local DB when a different user signs in', async () => {
    const db = createMemoryDb();
    const store = createMemoryStore();
    const fakeStorage = {
      sqlite: {
        open: async () => ({
          execute: db.adapter.execute,
          query: db.adapter.query,
          transaction: db.adapter.transaction,
          close: async () => {},
        }),
      },
    } as unknown as Parameters<typeof accountSources.signInAccount>[2];

    globalThis.fetch = (async (url: unknown) => {
      const target = String(url);
      if (target.endsWith('/auth/v1/token?grant_type=password')) {
        return new Response(
          JSON.stringify({
            access_token: 'tok-b',
            refresh_token: 'ref-b',
            expires_in: 3600,
            user: { id: 'user-b', email: 'b@kaizen.test', is_anonymous: false },
          }),
          { status: 200 },
        );
      }
      // Return immediate 400 error so PostgREST fails fast without retry backoff.
      return new Response(JSON.stringify({ message: 'Offline' }), { status: 400 });
    }) as typeof fetch;

    try {
      await migrateDb(db.adapter);
      await ensureUserSeeded(db.adapter, 'user-a', 1000);
      await createGoal(
        db.adapter,
        { title: 'User A Private Goal', area: 'work', targetUnit: 'sessions', weeklyTarget: 1 },
        1100,
        undefined,
        'user-a',
      );

      const res = await accountSources.signInAccount(['b@kaizen.test', 'secret123', 2000], store, fakeStorage);
      expect(res.ok).toBe(true);
      const goals = await listGoals(db.adapter);
      expect(goals.some((g) => g.title === 'User A Private Goal')).toBe(false);
    } finally {
      db.raw.close();
    }
  });

  test('regression: sync reconciles duplicate v1->v2 goal_areas by name without creating duplicates', async () => {
    const db = createMemoryDb();
    const remote = new InMemoryRemoteSync();
    try {
      await migrateDb(db.adapter);
      // Local v1->v2 client backfilled 'Work' with cli-work; server already created srv-work.
      await db.adapter.transaction([
        {
          sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('cli-work', 'user-1', 'Work', 0, 1000, NULL, 'pending')`,
        },
        {
          sql: `INSERT INTO goals (id, user_id, title, area_id, area, target_unit, weekly_target, archived, updated_at, deleted_at, sync_state)
                VALUES ('g-1', 'user-1', 'Launch', 'cli-work', 'Work', 'sessions', 2, 0, 1000, NULL, 'synced')`,
        },
        { sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', 'user-1')` },
      ]);
      remote.putDirect('goal_areas', {
        id: 'srv-work',
        user_id: 'user-1',
        name: 'Work',
        sort_order: 0,
        updated_at: 1000,
        deleted_at: null,
      });

      await syncWithCloud(db.adapter, remote, 'user-1', 2000);
      expect(remote.tables.get('goal_areas')!.size).toBe(1);
      expect(remote.tables.get('goal_areas')!.has('srv-work')).toBe(true);
      const goals = await listGoals(db.adapter);
      expect(goals[0].area_id).toBe('srv-work');
    } finally {
      db.raw.close();
    }
  });

  test('v3 sync codec includes block_templates between goals and mode_blocks and round-trips is_rest and template_id', () => {
    const keys = Object.keys(TABLE_SPECS);
    expect(keys.indexOf('goals')).toBeLessThan(keys.indexOf('block_templates'));
    expect(keys.indexOf('block_templates')).toBeLessThan(keys.indexOf('mode_blocks'));

    const remoteTpl = sqliteRowToRemote(
      'block_templates',
      ['tpl-1', null, 'Wind Down', 'a-personal', 1, null, 'sage', 0, 1000, null],
      'user-1',
    );
    expect(remoteTpl.is_rest).toBe(true);
    expect(remoteTpl.color).toBe('sage');
    const backTpl = remoteRowToSqliteParams('block_templates', remoteTpl);
    expect(backTpl[TABLE_SPECS.block_templates.sqliteColumns.indexOf('is_rest')]).toBe(1);
    expect(backTpl[TABLE_SPECS.block_templates.sqliteColumns.indexOf('color')]).toBe('sage');

    const remoteMb = sqliteRowToRemote(
      'mode_blocks',
      ['mb-1', null, 'm-1', 'tpl-1', 'Wind Down', 'rest', 'steel', 1140, 1200, null, 0, 1000, null],
      'user-1',
    );
    expect(remoteMb.template_id).toBe('tpl-1');
    expect(remoteMb.color).toBe('steel');
    const backMb = remoteRowToSqliteParams('mode_blocks', remoteMb);
    expect(backMb[TABLE_SPECS.mode_blocks.sqliteColumns.indexOf('template_id')]).toBe('tpl-1');
    expect(backMb[TABLE_SPECS.mode_blocks.sqliteColumns.indexOf('color')]).toBe('steel');
  });

  test('v3 Postgres migration configures block_templates RLS, triggers, and extended area delete guard', () => {
    const sql = readFileSync(
      join(import.meta.dir, '..', 'supabase', 'migrations', '20261225123000_v3_block_templates.sql'),
      'utf8',
    ).toLowerCase();
    expect(sql).toContain('create table if not exists public.block_templates');
    expect(sql).toContain('alter table public.block_templates enable row level security');
    expect(sql).toContain('to authenticated');
    expect(sql).toContain('block_templates_sync_before_write');
    expect(sql).toContain('kaizen_sync_before_write');
    expect(sql).toContain('block_templates_z_prevent_used_delete');
    expect(sql).toContain('kaizen_prevent_used_area_delete');
    expect(sql).toContain('security invoker');
    expect(sql).toContain('references public.block_templates(id) on delete restrict');
    expect(sql).toContain('public.block_templates bt');
  });

  test('regression: sync reconciles duplicate v2->v3 block_templates cleanly without duplicates', async () => {
    const db = createMemoryDb();
    const remote = new InMemoryRemoteSync();
    try {
      await migrateDb(db.adapter);
      await db.adapter.transaction([
        {
          sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('srv-work', 'user-1', 'Work', 0, 1000, NULL, 'synced')`,
        },
        {
          sql: `INSERT INTO day_modes (id, user_id, name, shutdown_minute, weekdays_json, is_default, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('m-1', 'user-1', 'Workday', 1140, '[1,2,3,4,5]', 1, 0, 1000, NULL, 'synced')`,
        },
        {
          sql: `INSERT INTO block_templates (id, user_id, title, area_id, is_rest, goal_id, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('cli-tpl', 'user-1', 'Morning Deep Work', 'srv-work', 0, NULL, 0, 1000, NULL, 'pending')`,
        },
        {
          sql: `INSERT INTO mode_blocks (id, user_id, mode_id, template_id, title, category, start_minute, end_minute, goal_id, sort_order, updated_at, deleted_at, sync_state)
                VALUES ('mb-1', 'user-1', 'm-1', 'cli-tpl', 'Morning Deep Work', 'deep_work', 510, 630, NULL, 0, 1000, NULL, 'synced')`,
        },
        { sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', 'user-1')` },
      ]);

      remote.putDirect('goal_areas', {
        id: 'srv-work',
        user_id: 'user-1',
        name: 'Work',
        sort_order: 0,
        updated_at: 1000,
        deleted_at: null,
      });
      remote.putDirect('block_templates', {
        id: 'srv-tpl',
        user_id: 'user-1',
        title: 'Morning Deep Work',
        area_id: 'srv-work',
        is_rest: false,
        goal_id: null,
        color: 'default',
        sort_order: 0,
        updated_at: 1000,
        deleted_at: null,
      });

      await syncWithCloud(db.adapter, remote, 'user-1', 2000);
      expect(remote.tables.get('block_templates')!.size).toBe(1);
      expect(remote.tables.get('block_templates')!.has('srv-tpl')).toBe(true);
      const mbRes = await db.adapter.query(`SELECT template_id FROM mode_blocks WHERE id = 'mb-1'`);
      expect(String(mbRes.rows[0][0])).toBe('srv-tpl');
    } finally {
      db.raw.close();
    }
  });

  test('pushPendingChanges pushes active rows forward then tombstones in reverse FK order', async () => {
    const db = createMemoryDb();
    try {
      await migrateDb(db.adapter);
      await ensureSeeded(db.adapter, 1000);
      const modes = await listDayModes(db.adapter);
      const workday = modes.find((m) => m.name === 'Workday')!;

      // Mark everything synced first, then create an active insert + parent/child soft-deletes.
      await db.adapter.transaction([
        { sql: `UPDATE goal_areas SET sync_state = 'synced'` },
        { sql: `UPDATE day_modes SET sync_state = 'synced'` },
        { sql: `UPDATE goals SET sync_state = 'synced'` },
        { sql: `UPDATE block_templates SET sync_state = 'synced'` },
        { sql: `UPDATE mode_blocks SET sync_state = 'synced'` },
        { sql: `UPDATE habits SET sync_state = 'synced'` },
      ]);

      const tplRes = await db.adapter.query(
        `SELECT template_id FROM mode_blocks WHERE mode_id = ? LIMIT 1`,
        [workday.id],
      );
      const tplId = String(tplRes.rows[0][0]);
      await db.adapter.transaction([
        {
          sql: `UPDATE mode_blocks SET deleted_at = 2000, updated_at = 2000, sync_state = 'pending' WHERE mode_id = ?`,
          params: [workday.id],
        },
        {
          sql: `UPDATE block_templates SET deleted_at = 2100, updated_at = 2100, sync_state = 'pending' WHERE id = ?`,
          params: [tplId],
        },
        {
          sql: `UPDATE goals SET updated_at = 2050, sync_state = 'pending' WHERE deleted_at IS NULL LIMIT 1`,
        },
      ]);

      const ops: Array<{ table: SyncTable; deleted: boolean }> = [];
      const spy: RemoteSyncClient = {
        async upsert(table, rows) {
          ops.push({ table, deleted: rows[0]?.deleted_at !== null && rows[0]?.deleted_at !== undefined });
        },
        async pull() {
          return [];
        },
      };

      const pushed = await pushPendingChanges(db.adapter, spy, 'user-1');
      expect(pushed).toBeGreaterThan(0);
      const activeIdx = ops.findIndex((o) => o.table === 'goals' && !o.deleted);
      const mbDeleteIdx = ops.findIndex((o) => o.table === 'mode_blocks' && o.deleted);
      const tplDeleteIdx = ops.findIndex((o) => o.table === 'block_templates' && o.deleted);
      expect(activeIdx).toBeGreaterThanOrEqual(0);
      expect(mbDeleteIdx).toBeGreaterThan(activeIdx);
      expect(tplDeleteIdx).toBeGreaterThan(mbDeleteIdx);
    } finally {
      db.raw.close();
    }
  });
});
