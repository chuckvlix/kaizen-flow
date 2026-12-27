import type { Database, SQLCommand, SQLExecution, SQLRows, SQLValue, Storage } from '../../app.contract.d.ts';
import { DEFAULT_GOAL_AREA_KEYS, DEFAULT_GOAL_AREA_LABELS } from '../domain/types.ts';
import { SCHEMA_STATEMENTS, SCHEMA_STATEMENTS_V2, SCHEMA_STATEMENTS_V3, SCHEMA_VERSION } from './schema.ts';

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

async function getTableColumns(db: DbAdapter, table: string): Promise<Set<string>> {
  const info = await db.query(`PRAGMA table_info(${table})`);
  return new Set(info.rows.map((r) => asString(r[1])));
}

/** Backfill v2 goal_areas and goals.area_id for existing v1 databases. */
async function buildV2BackfillCommands(db: DbAdapter): Promise<SQLCommand[]> {
  const commands: SQLCommand[] = [];
  const goalsRes = await db.query(
    `SELECT id, user_id, area, updated_at FROM goals WHERE area_id IS NULL OR area_id = ''`,
  );
  if (goalsRes.rows.length === 0) {
    return commands;
  }

  const existingAreasRes = await db.query(
    `SELECT id, user_id, name, sort_order FROM goal_areas WHERE deleted_at IS NULL`,
  );

  // Key: `${userId ?? ''}\0${lowerName}` -> area id
  const areaByUserAndName = new Map<string, string>();
  const maxSortByUser = new Map<string, number>();

  for (const row of existingAreasRes.rows) {
    const id = asString(row[0]);
    const userId = asNullableString(row[1]) ?? '';
    const name = asString(row[2]);
    const sortOrder = asNumber(row[3], 0);
    areaByUserAndName.set(`${userId}\0${name.trim().toLowerCase()}`, id);
    maxSortByUser.set(userId, Math.max(maxSortByUser.get(userId) ?? -1, sortOrder));
  }

  const ensuredStarterUsers = new Set<string>();
  const nowMs = Date.now();

  const ensureStarterAreasForUser = (userId: string | null) => {
    const userKey = userId ?? '';
    if (ensuredStarterUsers.has(userKey)) return;
    ensuredStarterUsers.add(userKey);
    DEFAULT_GOAL_AREA_KEYS.forEach((key, idx) => {
      const label = DEFAULT_GOAL_AREA_LABELS[key];
      const mapKey = `${userKey}\0${label.toLowerCase()}`;
      if (areaByUserAndName.has(mapKey)) return;
      const newId = crypto.randomUUID();
      areaByUserAndName.set(mapKey, newId);
      maxSortByUser.set(userKey, Math.max(maxSortByUser.get(userKey) ?? -1, idx));
      commands.push({
        sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
              VALUES (?, ?, ?, ?, ?, NULL, 'pending')`,
        params: [newId, userId, label, idx, nowMs],
      });
    });
  };

  for (const row of goalsRes.rows) {
    const goalId = asString(row[0]);
    const userId = asNullableString(row[1]);
    const userKey = userId ?? '';
    const rawArea = asString(row[2]).trim();
    const updatedAt = asNumber(row[3], nowMs);

    ensureStarterAreasForUser(userId);

    const normalizedKey = rawArea.toLowerCase();
    const matchedStarter = DEFAULT_GOAL_AREA_KEYS.find((k) => k === normalizedKey);
    const displayName = matchedStarter
      ? DEFAULT_GOAL_AREA_LABELS[matchedStarter]
      : rawArea || DEFAULT_GOAL_AREA_LABELS.personal;

    const mapKey = `${userKey}\0${displayName.toLowerCase()}`;
    let areaId = areaByUserAndName.get(mapKey);
    if (!areaId) {
      areaId = crypto.randomUUID();
      const nextSort = (maxSortByUser.get(userKey) ?? -1) + 1;
      maxSortByUser.set(userKey, nextSort);
      areaByUserAndName.set(mapKey, areaId);
      commands.push({
        sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
              VALUES (?, ?, ?, ?, ?, NULL, 'pending')`,
        params: [areaId, userId, displayName, nextSort, updatedAt],
      });
    }

    commands.push({
      sql: `UPDATE goals SET area_id = ? WHERE id = ?`,
      params: [areaId, goalId],
    });
  }

  return commands;
}

/** Apply versioned SQLite schema migrations incrementally using PRAGMA user_version. */
export async function migrateDb(db: DbAdapter): Promise<void> {
  const res = await db.query('PRAGMA user_version');
  const currentVersion = Number(res.rows[0]?.[0] ?? 0);
  if (currentVersion >= SCHEMA_VERSION) return;

  if (currentVersion < 1) {
    const v1Commands: SQLCommand[] = SCHEMA_STATEMENTS.map((sql) => ({ sql }));
    v1Commands.push({ sql: 'PRAGMA user_version = 1' });
    await db.transaction(v1Commands);
  }

  if (currentVersion < 2) {
    const v2Commands: SQLCommand[] = SCHEMA_STATEMENTS_V2.map((sql) => ({ sql }));
    const goalCols = await getTableColumns(db, 'goals');
    if (!goalCols.has('area_id')) {
      v2Commands.push({ sql: 'ALTER TABLE goals ADD COLUMN area_id TEXT NULL' });
    }
    v2Commands.push({
      sql: 'CREATE INDEX IF NOT EXISTS idx_goals_area ON goals(area_id)',
    });

    const milestoneCols = await getTableColumns(db, 'goal_milestones');
    if (!milestoneCols.has('due_date')) {
      v2Commands.push({ sql: 'ALTER TABLE goal_milestones ADD COLUMN due_date TEXT NULL' });
    }
    await db.transaction(v2Commands);

    const backfillCommands = await buildV2BackfillCommands(db);
    backfillCommands.push({ sql: 'PRAGMA user_version = 2' });
    await db.transaction(backfillCommands);
  }

  if (currentVersion < 3) {
    const v3Commands: SQLCommand[] = SCHEMA_STATEMENTS_V3.map((sql) => ({ sql }));
    const mbCols = await getTableColumns(db, 'mode_blocks');
    if (!mbCols.has('template_id')) {
      v3Commands.push({ sql: 'ALTER TABLE mode_blocks ADD COLUMN template_id TEXT NULL' });
    }
    v3Commands.push({
      sql: 'CREATE INDEX IF NOT EXISTS idx_mode_blocks_template ON mode_blocks(template_id)',
    });
    await db.transaction(v3Commands);

    const backfillCommands = await buildV3BackfillCommands(db);
    backfillCommands.push({ sql: 'PRAGMA user_version = 3' });
    await db.transaction(backfillCommands);
  }

  if (currentVersion < 4) {
    const v4Commands: SQLCommand[] = [
      { sql: 'DROP INDEX IF EXISTS idx_goal_milestones_goal' },
      { sql: 'DROP TABLE IF EXISTS goal_milestones' },
      { sql: `DELETE FROM sync_meta WHERE key = 'cursor:goal_milestones'` },
    ];
    const goalCols = await getTableColumns(db, 'goals');
    if (!goalCols.has('target_date')) {
      v4Commands.push({ sql: 'ALTER TABLE goals ADD COLUMN target_date TEXT NULL' });
    }
    if (!goalCols.has('completed_at')) {
      v4Commands.push({ sql: 'ALTER TABLE goals ADD COLUMN completed_at INTEGER NULL' });
    }
    for (const table of ['block_templates', 'mode_blocks', 'day_blocks'] as const) {
      const cols = await getTableColumns(db, table);
      if (!cols.has('color')) {
        v4Commands.push({ sql: `ALTER TABLE ${table} ADD COLUMN color TEXT NOT NULL DEFAULT 'default'` });
      }
    }
    v4Commands.push({ sql: 'PRAGMA user_version = 4' });
    await db.transaction(v4Commands);
  }

  if (currentVersion < 5) {
    const v5Commands: SQLCommand[] = [];
    const goalCols = await getTableColumns(db, 'goals');
    if (!goalCols.has('sort_order')) {
      v5Commands.push({ sql: 'ALTER TABLE goals ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0' });
    }
    v5Commands.push({
      sql: 'CREATE INDEX IF NOT EXISTS idx_goals_sort ON goals(sort_order, updated_at)',
    });
    await db.transaction(v5Commands);

    const existingGoals = await db.query(
      `SELECT id, sort_order FROM goals WHERE deleted_at IS NULL ORDER BY updated_at ASC, id ASC`,
    );
    const hasCustomOrder = existingGoals.rows.some((r) => asNumber(r[1], 0) !== 0);
    const backfillCommands: SQLCommand[] = [];
    if (!hasCustomOrder) {
      existingGoals.rows.forEach((row, idx) => {
        backfillCommands.push({
          sql: `UPDATE goals SET sort_order = ? WHERE id = ?`,
          params: [idx, asString(row[0])],
        });
      });
    }
    backfillCommands.push({ sql: `PRAGMA user_version = ${SCHEMA_VERSION}` });
    await db.transaction(backfillCommands);
  }
}

/** Backfill v3 block_templates catalog rows and mode_blocks.template_id for existing v2 databases. */
async function buildV3BackfillCommands(db: DbAdapter): Promise<SQLCommand[]> {
  const commands: SQLCommand[] = [];
  const mbRes = await db.query(
    `SELECT id, user_id, title, category, goal_id, sort_order, updated_at
     FROM mode_blocks WHERE deleted_at IS NULL AND (template_id IS NULL OR template_id = '')
     ORDER BY sort_order ASC, updated_at ASC`,
  );
  if (mbRes.rows.length === 0) {
    return commands;
  }

  const [areasRes, goalsRes, templatesRes] = await Promise.all([
    db.query(`SELECT id, user_id, name, sort_order FROM goal_areas WHERE deleted_at IS NULL ORDER BY sort_order ASC`),
    db.query(`SELECT id, area_id FROM goals WHERE deleted_at IS NULL`),
    db.query(`SELECT id, user_id, title, area_id, is_rest, goal_id, sort_order FROM block_templates WHERE deleted_at IS NULL ORDER BY sort_order ASC`),
  ]);

  const areaByUserAndName = new Map<string, string>();
  const firstAreaByUser = new Map<string, string>();
  const maxAreaSortByUser = new Map<string, number>();

  for (const row of areasRes.rows) {
    const id = asString(row[0]);
    const userKey = asNullableString(row[1]) ?? '';
    const name = asString(row[2]);
    const sortOrder = asNumber(row[3], 0);
    areaByUserAndName.set(`${userKey}\0${name.trim().toLowerCase()}`, id);
    if (!firstAreaByUser.has(userKey)) firstAreaByUser.set(userKey, id);
    maxAreaSortByUser.set(userKey, Math.max(maxAreaSortByUser.get(userKey) ?? -1, sortOrder));
  }

  const goalAreaById = new Map<string, string>();
  for (const row of goalsRes.rows) {
    goalAreaById.set(asString(row[0]), asString(row[1]));
  }

  const tplByKey = new Map<string, string>();
  const maxTplSortByUser = new Map<string, number>();
  for (const row of templatesRes.rows) {
    const id = asString(row[0]);
    const userKey = asNullableString(row[1]) ?? '';
    const title = asString(row[2]).trim().toLowerCase();
    const areaId = asString(row[3]);
    const isRest = asBool(row[4]) ? 1 : 0;
    const goalId = asNullableString(row[5]) ?? '';
    const sortOrder = asNumber(row[6], 0);
    tplByKey.set(`${userKey}\0${title}\0${areaId}\0${isRest}\0${goalId}`, id);
    maxTplSortByUser.set(userKey, Math.max(maxTplSortByUser.get(userKey) ?? -1, sortOrder));
  }

  const ensuredAreasUsers = new Set<string>();
  const nowMs = Date.now();
  const ensureStarterAreas = (userId: string | null) => {
    const userKey = userId ?? '';
    if (ensuredAreasUsers.has(userKey)) return;
    ensuredAreasUsers.add(userKey);
    DEFAULT_GOAL_AREA_KEYS.forEach((key, idx) => {
      const label = DEFAULT_GOAL_AREA_LABELS[key];
      const mapKey = `${userKey}\0${label.toLowerCase()}`;
      if (areaByUserAndName.has(mapKey)) return;
      const newId = crypto.randomUUID();
      areaByUserAndName.set(mapKey, newId);
      if (!firstAreaByUser.has(userKey)) firstAreaByUser.set(userKey, newId);
      maxAreaSortByUser.set(userKey, Math.max(maxAreaSortByUser.get(userKey) ?? -1, idx));
      commands.push({
        sql: `INSERT INTO goal_areas (id, user_id, name, sort_order, updated_at, deleted_at, sync_state)
              VALUES (?, ?, ?, ?, ?, NULL, 'pending')`,
        params: [newId, userId, label, idx, nowMs],
      });
    });
  };

  for (const row of mbRes.rows) {
    const mbId = asString(row[0]);
    const userId = asNullableString(row[1]);
    const userKey = userId ?? '';
    const title = asString(row[2]).trim() || 'Time Block';
    const category = asString(row[3], 'custom');
    const goalId = asNullableString(row[4]);
    const updatedAt = asNumber(row[6], nowMs);
    const isRest = category === 'rest' ? 1 : 0;

    let areaId = goalId ? goalAreaById.get(goalId) : undefined;
    if (!areaId) {
      const targetName =
        category === 'deep_work'
          ? 'work'
          : category === 'study'
            ? 'study'
            : category === 'exercise'
              ? 'exercise'
              : 'personal';
      areaId = areaByUserAndName.get(`${userKey}\0${targetName}`) ?? firstAreaByUser.get(userKey);
      if (!areaId) {
        ensureStarterAreas(userId);
        areaId = areaByUserAndName.get(`${userKey}\0${targetName}`) ?? firstAreaByUser.get(userKey)!;
      }
    }

    const dedupeKey = `${userKey}\0${title.toLowerCase()}\0${areaId}\0${isRest}\0${goalId ?? ''}`;
    let templateId = tplByKey.get(dedupeKey);
    if (!templateId) {
      templateId = crypto.randomUUID();
      const nextSort = (maxTplSortByUser.get(userKey) ?? -1) + 1;
      maxTplSortByUser.set(userKey, nextSort);
      tplByKey.set(dedupeKey, templateId);
      commands.push({
        sql: `INSERT INTO block_templates (id, user_id, title, area_id, is_rest, goal_id, sort_order, updated_at, deleted_at, sync_state)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending')`,
        params: [templateId, userId, title, areaId, isRest, goalId, nextSort, updatedAt],
      });
    }

    commands.push({
      sql: `UPDATE mode_blocks SET template_id = ? WHERE id = ?`,
      params: [templateId, mbId],
    });
  }

  return commands;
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
