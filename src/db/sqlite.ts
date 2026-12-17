import type { Database, SQLCommand, SQLExecution, SQLRows, SQLValue, Storage } from '../../app.contract.d.ts';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION } from './schema.ts';

export const DB_PATH = 'app:/data/kaizen.db';
export const sqliteGrants = `sqlite.open ${DB_PATH}`;

/** Narrow database interface satisfied by Exact's Database and test adapters. */
export interface DbAdapter {
  execute(sql: string, params?: SQLValue[]): Promise<SQLExecution>;
  query(sql: string, params?: SQLValue[]): Promise<SQLRows>;
  transaction(commands: SQLCommand[]): Promise<SQLExecution[]>;
}

let queue: Promise<unknown> = Promise.resolve();
let migrated = false;

/** Check whether an error came from Exact's build-time `bake` stage where storage is absent. */
export function isBakeStorageError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'bake'
  );
}

/** Apply versioned SQLite schema migrations idempotently using PRAGMA user_version. */
export async function migrateDb(db: DbAdapter): Promise<void> {
  const res = await db.query('PRAGMA user_version');
  const currentVersion = Number(res.rows[0]?.[0] ?? 0);
  if (currentVersion >= SCHEMA_VERSION) return;

  const commands: SQLCommand[] = SCHEMA_STATEMENTS.map((sql) => ({ sql }));
  commands.push({ sql: `PRAGMA user_version = ${SCHEMA_VERSION}` });
  await db.transaction(commands);
}

/**
 * Serialize SQLite access and close the handle in `finally` to release
 * Exact's web cross-tab database lock cleanly after every source answer.
 */
export function useDb<T>(storage: Storage, work: (db: Database) => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const db = await storage.sqlite.open(DB_PATH);
    try {
      if (!migrated) {
        await migrateDb(db);
        migrated = true;
      }
      return await work(db);
    } finally {
      await db.close();
    }
  });
  queue = run.catch(() => {});
  return run;
}

/** Reset migration memoization (for tests). */
export function resetDbStateForTests(): void {
  migrated = false;
  queue = Promise.resolve();
}

/** Coerce SQLite integer/bigint values safely to JS numbers. */
export function asNumber(v: SQLValue | undefined, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  return Number(v);
}

/** Coerce nullable SQLite integer/bigint values to `number | null`. */
export function asNullableNumber(v: SQLValue | undefined): number | null {
  if (v === null || v === undefined) return null;
  return Number(v);
}

/** Coerce SQLite text values to strings. */
export function asString(v: SQLValue | undefined, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

/** Coerce nullable SQLite text values to `string | null`. */
export function asNullableString(v: SQLValue | undefined): string | null {
  if (v === null || v === undefined) return null;
  return String(v);
}

/** Coerce SQLite 0/1 flags to booleans. */
export function asBool(v: SQLValue | undefined): boolean {
  return Number(v ?? 0) !== 0;
}
