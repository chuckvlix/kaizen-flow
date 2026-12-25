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

const PULL_PAGE_SIZE = 1000;

export interface RemoteSyncClient {
  upsert(table: SyncTable, rows: RemoteRow[]): Promise<void>;
  pull(table: SyncTable, sinceSyncSeq: number): Promise<RemoteRow[]>;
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
      const onConflict = TABLE_SPECS[table].remoteConflictTarget ?? 'id';
      const { error } = await db.from(table).upsert(rows, { onConflict });
      if (error) {
        throw new Error(`Sync push failed for ${table}: ${error.message}`);
      }
    },
    async pull(table, sinceSyncSeq) {
      const rows: RemoteRow[] = [];
      let cursor = sinceSyncSeq;
      while (true) {
        const { data, error } = await db
          .from(table)
          .select('*')
          .gt('sync_seq', cursor)
          .order('sync_seq', { ascending: true })
          .limit(PULL_PAGE_SIZE);
        if (error) {
          throw new Error(`Sync pull failed for ${table}: ${error.message}`);
        }
        const page = (data ?? []) as RemoteRow[];
        if (page.length === 0) {
          break;
        }
        rows.push(...page);
        const lastSeq = Number(page[page.length - 1]?.sync_seq ?? cursor);
        if (!Number.isFinite(lastSeq) || lastSeq <= cursor) {
          throw new Error(`Sync pull cursor did not advance for ${table}`);
        }
        cursor = lastSeq;
      }
      return rows;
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

export function tableCursorKey(table: SyncTable): string {
  return `last_pulled_seq:${table}`;
}

function createEmptyTableCursors(): Record<SyncTable, number> {
  const cursors = {} as Record<SyncTable, number>;
  for (const table of SYNC_TABLES) {
    cursors[table] = 0;
  }
  return cursors;
}

export async function getTableCursor(db: DbAdapter, table: SyncTable): Promise<number> {
  const raw = await getSyncMeta(db, tableCursorKey(table));
  if (!raw) return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export async function getTableCursors(db: DbAdapter): Promise<Record<SyncTable, number>> {
  const cursors = createEmptyTableCursors();
  const res = await db.query(
    `SELECT key, value FROM sync_meta WHERE key LIKE 'last_pulled_seq:%'`,
  );
  const byKey = new Map<string, string>();
  for (const row of res.rows) {
    byKey.set(asString(row[0]), asString(row[1]));
  }
  for (const table of SYNC_TABLES) {
    const raw = byKey.get(tableCursorKey(table));
    if (!raw) continue;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) {
      cursors[table] = parsed;
    }
  }
  return cursors;
}

export async function setTableCursors(
  db: DbAdapter,
  cursors: Record<SyncTable, number>,
): Promise<void> {
  const commands: SQLCommand[] = SYNC_TABLES.map((table) => ({
    sql: `INSERT INTO sync_meta (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(CAST(sync_meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`,
    params: [tableCursorKey(table), String(cursors[table] ?? 0)],
  }));
  await db.transaction(commands);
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

function buildResetLocalCommands(): SQLCommand[] {
  return [
    // Delete in reverse FK order.
    ...[...SYNC_TABLES].reverse().map((table) => ({ sql: `DELETE FROM ${table}` })),
    ...SYNC_TABLES.map((table) => ({
      sql: `INSERT INTO sync_meta (key, value) VALUES (?, '0')
            ON CONFLICT(key) DO UPDATE SET value = '0'`,
      params: [tableCursorKey(table)],
    })),
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('last_pulled_seq', '0')
            ON CONFLICT(key) DO UPDATE SET value = '0'`,
    },
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('last_pulled_at', '0')
            ON CONFLICT(key) DO UPDATE SET value = '0'`,
    },
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('last_synced_at', '0')
            ON CONFLICT(key) DO UPDATE SET value = '0'`,
    },
    { sql: `DELETE FROM sync_meta WHERE key IN ('seed_row_ids', 'seed_created_at')` },
  ];
}

function buildWipeCommands(userId: string): SQLCommand[] {
  return [
    ...buildResetLocalCommands(),
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('guest_pristine', '0')
            ON CONFLICT(key) DO UPDATE SET value = '0'`,
    },
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      params: [userId],
    },
  ];
}

interface SeedRowIds {
  goal_areas?: string[];
  day_modes?: string[];
  goals?: string[];
  block_templates?: string[];
  mode_blocks?: string[];
  goal_milestones?: string[];
  habits?: string[];
}

function sqlPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/**
 * Remove untouched auto-seeded starter rows (and untouched materialized day rows)
 * before claiming a dirty guest's local edits into an existing cloud account.
 */
export async function pruneUntouchedSeedRows(db: DbAdapter): Promise<void> {
  const rawIds = await getSyncMeta(db, 'seed_row_ids');
  const rawCreatedAt = await getSyncMeta(db, 'seed_created_at');
  if (!rawIds || !rawCreatedAt) return;

  const seedCreatedAt = Number(rawCreatedAt);
  if (!Number.isFinite(seedCreatedAt)) return;

  let seedIds: SeedRowIds;
  try {
    seedIds = JSON.parse(rawIds) as SeedRowIds;
  } catch {
    return;
  }

  const goalAreaIds = Array.isArray(seedIds.goal_areas) ? seedIds.goal_areas : [];
  const dayModeIds = Array.isArray(seedIds.day_modes) ? seedIds.day_modes : [];
  const goalIds = Array.isArray(seedIds.goals) ? seedIds.goals : [];
  const blockTemplateIds = Array.isArray(seedIds.block_templates) ? seedIds.block_templates : [];
  const modeBlockIds = Array.isArray(seedIds.mode_blocks) ? seedIds.mode_blocks : [];
  const milestoneIds = Array.isArray(seedIds.goal_milestones) ? seedIds.goal_milestones : [];
  const habitIds = Array.isArray(seedIds.habits) ? seedIds.habits : [];

  const commands: SQLCommand[] = [];

  if (modeBlockIds.length > 0) {
    commands.push({
      sql: `DELETE FROM day_blocks
            WHERE user_id IS NULL
              AND source_mode_block_id IN (${sqlPlaceholders(modeBlockIds.length)})
              AND status = 'planned'
              AND actual_minutes = 0
              AND moved_to_date IS NULL
              AND friction_tag IS NULL
              AND friction_note = ''
              AND is_overtime = 0
              AND deleted_at IS NULL`,
      params: modeBlockIds,
    });
  }

  commands.push({
    sql: `DELETE FROM day_instances
          WHERE user_id IS NULL
            AND shutdown_completed_at IS NULL
            AND reflection_note = ''
            AND deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM day_blocks b WHERE b.date_key = day_instances.date_key)`,
  });

  if (modeBlockIds.length > 0) {
    commands.push({
      sql: `DELETE FROM mode_blocks
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(modeBlockIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL`,
      params: [...modeBlockIds, seedCreatedAt],
    });
  }

  if (blockTemplateIds.length > 0) {
    commands.push({
      sql: `DELETE FROM block_templates
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(blockTemplateIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM mode_blocks mb WHERE mb.template_id = block_templates.id)`,
      params: [...blockTemplateIds, seedCreatedAt],
    });
  }

  if (milestoneIds.length > 0) {
    commands.push({
      sql: `DELETE FROM goal_milestones
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(milestoneIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL`,
      params: [...milestoneIds, seedCreatedAt],
    });
  }

  if (habitIds.length > 0) {
    commands.push({
      sql: `DELETE FROM habits
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(habitIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM habit_logs hl WHERE hl.habit_id = habits.id)`,
      params: [...habitIds, seedCreatedAt],
    });
  }

  if (goalIds.length > 0) {
    commands.push({
      sql: `DELETE FROM goals
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(goalIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM goal_milestones gm WHERE gm.goal_id = goals.id)
              AND NOT EXISTS (SELECT 1 FROM block_templates bt WHERE bt.goal_id = goals.id)
              AND NOT EXISTS (SELECT 1 FROM mode_blocks mb WHERE mb.goal_id = goals.id)
              AND NOT EXISTS (SELECT 1 FROM day_blocks db2 WHERE db2.goal_id = goals.id)`,
      params: [...goalIds, seedCreatedAt],
    });
  }

  if (goalAreaIds.length > 0) {
    commands.push({
      sql: `DELETE FROM goal_areas
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(goalAreaIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.area_id = goal_areas.id)
              AND NOT EXISTS (SELECT 1 FROM block_templates bt WHERE bt.area_id = goal_areas.id)`,
      params: [...goalAreaIds, seedCreatedAt],
    });
  }

  if (dayModeIds.length > 0) {
    commands.push({
      sql: `DELETE FROM day_modes
            WHERE user_id IS NULL
              AND id IN (${sqlPlaceholders(dayModeIds.length)})
              AND updated_at = ?
              AND deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM mode_blocks mb WHERE mb.mode_id = day_modes.id)
              AND NOT EXISTS (SELECT 1 FROM day_instances di WHERE di.mode_id = day_modes.id)`,
      params: [...dayModeIds, seedCreatedAt],
    });
  }

  commands.push({
    sql: `DELETE FROM sync_meta WHERE key IN ('seed_row_ids', 'seed_created_at')`,
  });

  await db.transaction(commands);
}

/** Clear all local user rows, sync cursors, and account ownership metadata on sign-out. */
export async function clearLocalUserData(db: DbAdapter): Promise<void> {
  await db.transaction([
    ...buildResetLocalCommands(),
    { sql: `DELETE FROM sync_meta WHERE key IN ('owner_user_id', 'guest_pristine')` },
  ]);
}

/**
 * Prepare local SQLite ownership before syncing for `userId`:
 * - If unowned or owned by the same user, claims guest rows (`user_id IS NULL`).
 * - If owned by a different user, clears local user data so accounts never cross-contaminate.
 */
export async function prepareLocalOwner(db: DbAdapter, userId: string): Promise<void> {
  const previousOwner = await getSyncMeta(db, 'owner_user_id');

  if (previousOwner && previousOwner !== userId) {
    await db.transaction(buildWipeCommands(userId));
    return;
  }

  const claimCommands: SQLCommand[] = SYNC_TABLES.map((table) => ({
    sql: `UPDATE ${table} SET user_id = ?, sync_state = 'pending' WHERE user_id IS NULL`,
    params: [userId],
  }));
  claimCommands.push(
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('guest_pristine', '0')
            ON CONFLICT(key) DO UPDATE SET value = '0'`,
    },
    {
      sql: `INSERT INTO sync_meta (key, value) VALUES ('owner_user_id', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      params: [userId],
    },
  );
  await db.transaction(claimCommands);
}

/**
 * Push all locally pending rows in 2 FK-safe passes:
 * 1) Active rows (`deleted_at IS NULL`) in forward FK order.
 * 2) Soft-delete tombstones (`deleted_at IS NOT NULL`) in reverse FK order so child
 *    tombstones reach Postgres before parent soft-delete guard triggers run.
 */
export async function pushPendingChanges(
  db: DbAdapter,
  remote: RemoteSyncClient,
  userId: string,
): Promise<number> {
  let pushed = 0;

  const pushPass = async (table: SyncTable, deletedOnly: boolean) => {
    const cols = TABLE_SPECS[table].sqliteColumns.join(', ');
    const deletedFilter = deletedOnly ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL';
    const res = await db.query(
      `SELECT ${cols} FROM ${table} WHERE sync_state = 'pending' AND ${deletedFilter} ORDER BY updated_at ASC`,
    );
    if (res.rows.length === 0) return;

    const remoteRows = res.rows.map((row) => sqliteRowToRemote(table, row, userId));
    await remote.upsert(table, remoteRows);

    // Only mark synced when updated_at still matches what we pushed (guards concurrent edits).
    const updatedAtIndex = TABLE_SPECS[table].sqliteColumns.indexOf('updated_at');
    const markCommands: SQLCommand[] = res.rows.map((row) => ({
      sql: `UPDATE ${table} SET sync_state = 'synced' WHERE id = ? AND updated_at = ?`,
      params: [asString(row[0]), asNumber(row[updatedAtIndex])],
    }));
    await db.transaction(markCommands);
    pushed += remoteRows.length;
  };

  for (const table of SYNC_TABLES) {
    await pushPass(table, false);
  }
  for (const table of [...SYNC_TABLES].reverse()) {
    await pushPass(table, true);
  }

  return pushed;
}

async function applyRemoteTableRows(
  db: DbAdapter,
  table: SyncTable,
  remoteRows: RemoteRow[],
  currentMaxSyncSeq: number,
  persistCursor = false,
): Promise<{ pulled: number; maxSyncSeq: number }> {
  let pulled = 0;
  let maxSyncSeq = currentMaxSyncSeq;
  if (remoteRows.length === 0) {
    return { pulled, maxSyncSeq };
  }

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
    const remoteSyncSeq = Number(remoteRow.sync_seq ?? 0);
    if (remoteSyncSeq > maxSyncSeq) {
      maxSyncSeq = remoteSyncSeq;
    }

    const localById = await db.query(
      `SELECT updated_at FROM ${table} WHERE id = ? LIMIT 1`,
      [id],
    );
    if (localById.rows[0] && asNumber(localById.rows[0][0]) > remoteUpdatedAt) {
      // Local edit is strictly newer — keep local pending change for the next push.
      continue;
    }

    // Reconcile non-deleted goal_areas by case-insensitive trimmed name to prevent duplicates
    // when upgrading v1->v2 or creating the same area offline on two devices.
    if (table === 'goal_areas' && (remoteRow.deleted_at === null || remoteRow.deleted_at === undefined)) {
      const remoteName = String(remoteRow.name ?? '').trim().toLowerCase();
      if (remoteName.length > 0) {
        const sameName = await db.query(
          `SELECT id, name, updated_at FROM goal_areas
           WHERE deleted_at IS NULL AND id != ? AND LOWER(TRIM(name)) = ? LIMIT 1`,
          [id, remoteName],
        );
        if (sameName.rows[0]) {
          const dupId = asString(sameName.rows[0][0]);
          const dupName = asString(sameName.rows[0][1]);
          const dupUpdatedAt = asNumber(sameName.rows[0][2]);
          commands.push({
            sql: `INSERT INTO goal_areas (${colsWithSync.join(', ')})
                  VALUES (${placeholders})
                  ON CONFLICT(id) DO UPDATE SET ${updateAssignments}`,
            params: remoteRowToSqliteParams(table, remoteRow),
          });
          commands.push({
            sql: `UPDATE goals SET area_id = ? WHERE area_id = ?`,
            params: [id, dupId],
          });
          commands.push({
            sql: `UPDATE block_templates SET area_id = ? WHERE area_id = ?`,
            params: [id, dupId],
          });
          commands.push({
            sql: `DELETE FROM goal_areas WHERE id = ?`,
            params: [dupId],
          });
          if (dupUpdatedAt > remoteUpdatedAt) {
            // Preserve the newer local row's name/casing on the canonical remote id and keep it pending.
            commands.push({
              sql: `UPDATE goal_areas SET name = ?, updated_at = ?, sync_state = 'pending' WHERE id = ?`,
              params: [dupName, dupUpdatedAt, id],
            });
          }
          pulled += 1;
          continue;
        }
      }
    }

    // Reconcile non-deleted block_templates by (title, area_id, is_rest, goal_id) to prevent duplicates
    // when upgrading v2->v3 on multiple devices independently.
    if (table === 'block_templates' && (remoteRow.deleted_at === null || remoteRow.deleted_at === undefined)) {
      const remoteTitle = String(remoteRow.title ?? '').trim().toLowerCase();
      const remoteAreaId = String(remoteRow.area_id ?? '');
      const remoteIsRest = remoteRow.is_rest ? 1 : 0;
      const remoteGoalId = remoteRow.goal_id === null || remoteRow.goal_id === undefined ? '' : String(remoteRow.goal_id);
      if (remoteTitle.length > 0 && remoteAreaId.length > 0) {
        const sameTpl = await db.query(
          `SELECT id, title, updated_at FROM block_templates
           WHERE deleted_at IS NULL AND id != ?
             AND LOWER(TRIM(title)) = ?
             AND area_id = ?
             AND is_rest = ?
             AND COALESCE(goal_id, '') = ?
           LIMIT 1`,
          [id, remoteTitle, remoteAreaId, remoteIsRest, remoteGoalId],
        );
        if (sameTpl.rows[0]) {
          const dupId = asString(sameTpl.rows[0][0]);
          const dupTitle = asString(sameTpl.rows[0][1]);
          const dupUpdatedAt = asNumber(sameTpl.rows[0][2]);
          commands.push({
            sql: `INSERT INTO block_templates (${colsWithSync.join(', ')})
                  VALUES (${placeholders})
                  ON CONFLICT(id) DO UPDATE SET ${updateAssignments}`,
            params: remoteRowToSqliteParams(table, remoteRow),
          });
          commands.push({
            sql: `UPDATE mode_blocks SET template_id = ? WHERE template_id = ?`,
            params: [id, dupId],
          });
          commands.push({
            sql: `DELETE FROM block_templates WHERE id = ?`,
            params: [dupId],
          });
          if (dupUpdatedAt > remoteUpdatedAt) {
            commands.push({
              sql: `UPDATE block_templates SET title = ?, updated_at = ?, sync_state = 'pending' WHERE id = ?`,
              params: [dupTitle, dupUpdatedAt, id],
            });
          }
          pulled += 1;
          continue;
        }
      }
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
          // Re-key the newer local row to the canonical remote id while keeping pending local fields.
          if (localById.rows[0]) {
            commands.push({
              sql: `DELETE FROM ${table} WHERE id = ?`,
              params: [id],
            });
          }
          commands.push({
            sql: `UPDATE ${table} SET id = ? WHERE id = ?`,
            params: [id, naturalId],
          });
          continue;
        }
      }
      // Delete any conflicting older row with the same natural key.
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

  if (persistCursor && maxSyncSeq > currentMaxSyncSeq) {
    commands.push({
      sql: `INSERT INTO sync_meta (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(CAST(sync_meta.value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`,
      params: [tableCursorKey(table), String(maxSyncSeq)],
    });
  }

  if (commands.length > 0) {
    await db.transaction(commands);
  }

  return { pulled, maxSyncSeq };
}

async function applyRemoteSnapshot(
  db: DbAdapter,
  snapshot: Map<SyncTable, RemoteRow[]>,
  sinceByTable: Partial<Record<SyncTable, number>>,
): Promise<{ pulled: number; cursors: Record<SyncTable, number> }> {
  let pulled = 0;
  const cursors = createEmptyTableCursors();

  for (const table of SYNC_TABLES) {
    const sinceTableSeq = sinceByTable[table] ?? 0;
    const rows = snapshot.get(table) ?? [];
    const res = await applyRemoteTableRows(db, table, rows, sinceTableSeq, true);
    pulled += res.pulled;
    cursors[table] = res.maxSyncSeq;
  }

  return { pulled, cursors };
}

/** Pull incremental remote changes per table ordered by server-monotonic `sync_seq` and apply LWW merges. */
export async function pullRemoteChanges(
  db: DbAdapter,
  remote: RemoteSyncClient,
  sinceByTable: Partial<Record<SyncTable, number>>,
): Promise<{ pulled: number; cursors: Record<SyncTable, number> }> {
  let pulled = 0;
  const cursors = createEmptyTableCursors();

  for (const table of SYNC_TABLES) {
    const sinceTableSeq = sinceByTable[table] ?? 0;
    const remoteRows = await remote.pull(table, sinceTableSeq);
    const res = await applyRemoteTableRows(db, table, remoteRows, sinceTableSeq, true);
    pulled += res.pulled;
    cursors[table] = res.maxSyncSeq;
  }

  return { pulled, cursors };
}

/** Run one full idempotent offline-first sync cycle: ownership/pristine check -> pull -> push -> per-table cursor advance. */
export async function syncWithCloud(
  db: DbAdapter,
  remote: RemoteSyncClient,
  userId: string,
  nowMs: number,
): Promise<SyncReport> {
  const previousOwner = await getSyncMeta(db, 'owner_user_id');
  const guestPristine = await getSyncMeta(db, 'guest_pristine');

  if (!previousOwner) {
    const prefetched = new Map<SyncTable, RemoteRow[]>();
    const prefetchedCursors = createEmptyTableCursors();
    let hasRemoteData = false;
    for (const table of SYNC_TABLES) {
      const rows = await remote.pull(table, 0);
      prefetched.set(table, rows);
      let tableMax = 0;
      for (const row of rows) {
        const seq = Number(row.sync_seq ?? 0);
        if (seq > tableMax) {
          tableMax = seq;
        }
      }
      prefetchedCursors[table] = tableMax;
      if (rows.length > 0) {
        hasRemoteData = true;
      }
    }

    if (guestPristine === '1' && hasRemoteData) {
      await db.transaction(buildWipeCommands(userId));
      const { pulled } = await applyRemoteSnapshot(db, prefetched, createEmptyTableCursors());
      await setTableCursors(db, prefetchedCursors);
      await setSyncMeta(db, 'last_synced_at', String(nowMs));
      const pendingRemaining = await countPendingChanges(db);
      return {
        pushed: 0,
        pulled,
        pendingRemaining,
        lastSyncedAt: nowMs,
      };
    }

    if (hasRemoteData) {
      await pruneUntouchedSeedRows(db);
      await prepareLocalOwner(db, userId);
      const prePull = await applyRemoteSnapshot(db, prefetched, createEmptyTableCursors());
      await setTableCursors(db, prefetchedCursors);
      const pushed = await pushPendingChanges(db, remote, userId);
      let pulled = prePull.pulled;
      if (pushed > 0) {
        const postPull = await pullRemoteChanges(db, remote, prefetchedCursors);
        await setTableCursors(db, postPull.cursors);
        pulled += postPull.pulled;
      }
      await setSyncMeta(db, 'last_synced_at', String(nowMs));
      const pendingRemaining = await countPendingChanges(db);
      return {
        pushed,
        pulled,
        pendingRemaining,
        lastSyncedAt: nowMs,
      };
    }

    await prepareLocalOwner(db, userId);
    const pushed = await pushPendingChanges(db, remote, userId);
    let pulled = 0;
    let cursors = createEmptyTableCursors();
    if (pushed > 0) {
      const postPull = await pullRemoteChanges(db, remote, cursors);
      pulled = postPull.pulled;
      cursors = postPull.cursors;
    }
    await setTableCursors(db, cursors);
    await setSyncMeta(db, 'last_synced_at', String(nowMs));
    const pendingRemaining = await countPendingChanges(db);
    return {
      pushed,
      pulled,
      pendingRemaining,
      lastSyncedAt: nowMs,
    };
  }

  await prepareLocalOwner(db, userId);
  const cursors = await getTableCursors(db);

  const prePull = await pullRemoteChanges(db, remote, cursors);
  await setTableCursors(db, prePull.cursors);
  const pushed = await pushPendingChanges(db, remote, userId);

  let pulled = prePull.pulled;
  if (pushed > 0) {
    const postPull = await pullRemoteChanges(db, remote, prePull.cursors);
    await setTableCursors(db, postPull.cursors);
    pulled += postPull.pulled;
  }

  await setSyncMeta(db, 'last_synced_at', String(nowMs));
  const pendingRemaining = await countPendingChanges(db);

  return {
    pushed,
    pulled,
    pendingRemaining,
    lastSyncedAt: nowMs,
  };
}
