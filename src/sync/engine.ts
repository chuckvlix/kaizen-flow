import type { PostgrestClient } from '@supabase/postgrest-js';
import type { SQLCommand, SQLValue } from '../../app.contract.d.ts';
import { asNumber, asString, type DbAdapter } from '../db/sqlite.ts';
import {
  SYNC_TABLES,
  TABLE_SPECS,
  remoteRowToSqliteParams,
  sqliteRowToRemote,
  type RemoteRow,
  type SyncTable,
} from './codec.ts';

export interface RemoteSyncClient {
  upsert(table: SyncTable, rows: RemoteRow[]): Promise<void>;
  pull(table: SyncTable, sinceUpdatedAt: number): Promise<RemoteRow[]>;
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  pendingRemaining: number;
  lastSyncedAt: number;
}

/** Create a RemoteSyncClient backed by Supabase PostgrestClient (respecting RLS). */
export function createPostgrestSyncClient(db: PostgrestClient): RemoteSyncClient {
  return {
    async upsert(table, rows) {
      if (rows.length === 0) return;
      const { error } = await db.from(table).upsert(rows, { onConflict: 'id' });
      if (error) {
        throw new Error(`Sync push failed for ${table}: ${error.message}`);
      }
    },
    async pull(table, sinceUpdatedAt) {
      const { data, error } = await db
        .from(table)
        .select('*')
        .gt('updated_at', sinceUpdatedAt)
        .order('updated_at', { ascending: true });
      if (error) {
        throw new Error(`Sync pull failed for ${table}: ${error.message}`);
      }
      return (data ?? []) as RemoteRow[];
    },
  };
}

export async function getSyncMeta(db: DbAdapter, key: string): Promise<string | null> {
  const res = await db.query(`SELECT value FROM sync_meta WHERE key = ? LIMIT 1`, [key]);
  return res.rows[0] ? asString(res.rows[0][0]) : null;
}

export async function setSyncMeta(db: DbAdapter, key: string, value: string): Promise<void> {
  await db.execute(
    `INSERT INTO sync_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}

/** Count all rows queued with `sync_state = 'pending'` across every synced table. */
export async function countPendingChanges(db: DbAdapter): Promise<number> {
  let total = 0;
  for (const table of SYNC_TABLES) {
    const res = await db.query(`SELECT COUNT(*) FROM ${table} WHERE sync_state = 'pending'`);
    total += asNumber(res.rows[0]?.[0], 0);
  }
  return total;
}

/**
 * Prepare local SQLite ownership before syncing for `userId`:
 * - If unowned or owned by the same user, claims guest rows (`user_id IS NULL`).
 * - If owned by a different user, clears local user data so accounts never cross-contaminate.
 */
export async function prepareLocalOwner(db: DbAdapter, userId: string): Promise<void> {
  const previousOwner = await getSyncMeta(db, 'owner_user_id');

  if (previousOwner && previousOwner !== userId) {
    const wipeCommands: SQLCommand[] = [
      // Delete in reverse FK order.
      ...[...SYNC_TABLES].reverse().map((table) => ({ sql: `DELETE FROM ${table}` })),
      {
        sql: `INSERT INTO sync_meta (key, value) VALUES ('last_pulled_at', '0')
              ON CONFLICT(key) DO UPDATE SET value = '0'`,
      },
      {
        sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        params: [userId],
      },
    ];
    await db.transaction(wipeCommands);
    return;
  }

  const claimCommands: SQLCommand[] = SYNC_TABLES.map((table) => ({
    sql: `UPDATE ${table} SET user_id = ?, sync_state = 'pending' WHERE user_id IS NULL`,
    params: [userId],
  }));
  claimCommands.push({
    sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    params: [userId],
  });
  await db.transaction(claimCommands);
}

/** Push all locally pending rows (including soft-delete tombstones) in FK order. */
export async function pushPendingChanges(
  db: DbAdapter,
  remote: RemoteSyncClient,
  userId: string,
): Promise<number> {
  let pushed = 0;

  for (const table of SYNC_TABLES) {
    const cols = TABLE_SPECS[table].sqliteColumns.join(', ');
    const res = await db.query(
      `SELECT ${cols} FROM ${table} WHERE sync_state = 'pending' ORDER BY updated_at ASC`,
    );
    if (res.rows.length === 0) continue;

    const remoteRows = res.rows.map((row) => sqliteRowToRemote(table, row, userId));
    await remote.upsert(table, remoteRows);

    // Only mark synced when updated_at still matches what we pushed (guards concurrent edits).
    const markCommands: SQLCommand[] = res.rows.map((row) => ({
      sql: `UPDATE ${table} SET sync_state = 'synced' WHERE id = ? AND updated_at = ?`,
      params: [asString(row[0]), asNumber(row[TABLE_SPECS[table].sqliteColumns.indexOf('updated_at')])],
    }));
    await db.transaction(markCommands);
    pushed += remoteRows.length;
  }

  return pushed;
}

/** Pull incremental remote changes and apply deterministic Last-Write-Wins merges. */
export async function pullRemoteChanges(
  db: DbAdapter,
  remote: RemoteSyncClient,
  sinceUpdatedAt: number,
): Promise<{ pulled: number; maxUpdatedAt: number }> {
  let pulled = 0;
  let maxUpdatedAt = sinceUpdatedAt;

  for (const table of SYNC_TABLES) {
    const remoteRows = await remote.pull(table, sinceUpdatedAt);
    if (remoteRows.length === 0) continue;

    const spec = TABLE_SPECS[table];
    const commands: SQLCommand[] = [];
    const colsWithSync = [...spec.sqliteColumns, 'sync_state'];
    const placeholders = colsWithSync.map(() => '?').join(', ');
    const updateAssignments = colsWithSync
      .filter((c) => c !== 'id')
      .map((c) => `${c} = excluded.${c}`)
      .join(', ');

    for (const remoteRow of remoteRows) {
      const id = String(remoteRow.id);
      const remoteUpdatedAt = Number(remoteRow.updated_at ?? 0);
      if (remoteUpdatedAt > maxUpdatedAt) {
        maxUpdatedAt = remoteUpdatedAt;
      }

      const localById = await db.query(
        `SELECT updated_at FROM ${table} WHERE id = ? LIMIT 1`,
        [id],
      );
      if (localById.rows[0] && asNumber(localById.rows[0][0]) > remoteUpdatedAt) {
        // Local edit is strictly newer — keep local pending change for next push.
        continue;
      }

      // Guard natural unique keys (day_instances.date_key, habit_logs.(habit_id,date_key), kaizen_reviews.week_start_key)
      // when two devices independently created the same date/week row with different UUIDs.
      if (spec.naturalKeyColumns && spec.naturalKeyColumns.length > 0) {
        const whereClause = spec.naturalKeyColumns.map((c) => `${c} = ?`).join(' AND ');
        const keyValues: SQLValue[] = spec.naturalKeyColumns.map((c) =>
          String(remoteRow[spec.sqliteToRemoteColumn?.[c] ?? c] ?? ''),
        );
        const existingNatural = await db.query(
          `SELECT id, updated_at FROM ${table} WHERE ${whereClause} LIMIT 1`,
          keyValues,
        );
        if (existingNatural.rows[0]) {
          const naturalId = asString(existingNatural.rows[0][0]);
          const naturalUpdatedAt = asNumber(existingNatural.rows[0][1]);
          if (naturalId !== id && naturalUpdatedAt > remoteUpdatedAt) {
            continue;
          }
        }
        // Delete any conflicting row with the same natural key (including earlier items in this batch).
        commands.push({
          sql: `DELETE FROM ${table} WHERE ${whereClause} AND id != ?`,
          params: [...keyValues, id],
        });
      }

      commands.push({
        sql: `INSERT INTO ${table} (${colsWithSync.join(', ')})
              VALUES (${placeholders})
              ON CONFLICT(id) DO UPDATE SET ${updateAssignments}`,
        params: remoteRowToSqliteParams(table, remoteRow),
      });
      pulled += 1;
    }

    if (commands.length > 0) {
      await db.transaction(commands);
    }
  }

  return { pulled, maxUpdatedAt };
}

/** Run one full idempotent offline-first sync cycle: claim/prepare -> push -> pull. */
export async function syncWithCloud(
  db: DbAdapter,
  remote: RemoteSyncClient,
  userId: string,
  nowMs: number,
): Promise<SyncReport> {
  await prepareLocalOwner(db, userId);
  const pushed = await pushPendingChanges(db, remote, userId);
  const lastPulledStr = await getSyncMeta(db, 'last_pulled_at');
  const since = lastPulledStr ? Number(lastPulledStr) : 0;

  const { pulled, maxUpdatedAt } = await pullRemoteChanges(db, remote, since);
  await setSyncMeta(db, 'last_pulled_at', String(maxUpdatedAt));
  await setSyncMeta(db, 'last_synced_at', String(nowMs));
  const pendingRemaining = await countPendingChanges(db);

  return {
    pushed,
    pulled,
    pendingRemaining,
    lastSyncedAt: nowMs,
  };
}
