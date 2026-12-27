import type { SQLValue } from '../../app.contract.d.ts';
import { normalizeBlockColor } from '../domain/types.ts';

/** Synced tables ordered strictly by foreign-key dependency order. */
export const SYNC_TABLES = [
  'goal_areas',
  'day_modes',
  'goals',
  'block_templates',
  'mode_blocks',
  'day_instances',
  'day_blocks',
  'habits',
  'habit_logs',
  'kaizen_reviews',
] as const;

export type SyncTable = (typeof SYNC_TABLES)[number];

export type RemoteRow = Record<string, unknown>;

export interface TableCodecSpec {
  /** Column names in local SQLite table order (excluding sync_state). */
  sqliteColumns: readonly string[];
  /** Boolean columns stored as 0/1 INTEGER in SQLite and boolean in Postgres. */
  boolColumns: ReadonlySet<string>;
  /** Optional natural unique columns used to avoid SQLite UNIQUE collisions on cross-device inserts. */
  naturalKeyColumns?: readonly string[];
  /** Optional PostgREST upsert onConflict target matching Postgres UNIQUE constraints. */
  remoteConflictTarget?: string;
  /** Mapping from SQLite column name to Postgres column name when they differ. */
  sqliteToRemoteColumn?: Readonly<Record<string, string>>;
}

export const TABLE_SPECS: Record<SyncTable, TableCodecSpec> = {
  goal_areas: {
    sqliteColumns: [
      'id',
      'user_id',
      'name',
      'sort_order',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(),
  },
  day_modes: {
    sqliteColumns: [
      'id',
      'user_id',
      'name',
      'shutdown_minute',
      'weekdays_json',
      'is_default',
      'sort_order',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(['is_default']),
    sqliteToRemoteColumn: { weekdays_json: 'weekdays' },
  },
  goals: {
    sqliteColumns: [
      'id',
      'user_id',
      'title',
      'area_id',
      'area',
      'target_unit',
      'weekly_target',
      'target_date',
      'completed_at',
      'sort_order',
      'archived',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(['archived']),
  },
  block_templates: {
    sqliteColumns: [
      'id',
      'user_id',
      'title',
      'area_id',
      'is_rest',
      'goal_id',
      'color',
      'sort_order',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(['is_rest']),
  },
  mode_blocks: {
    sqliteColumns: [
      'id',
      'user_id',
      'mode_id',
      'template_id',
      'title',
      'category',
      'color',
      'start_minute',
      'end_minute',
      'goal_id',
      'sort_order',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(),
  },
  day_instances: {
    sqliteColumns: [
      'id',
      'user_id',
      'date_key',
      'mode_id',
      'shutdown_minute',
      'shutdown_completed_at',
      'reflection_note',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(),
    naturalKeyColumns: ['date_key'],
    remoteConflictTarget: 'user_id,date_key',
  },
  day_blocks: {
    sqliteColumns: [
      'id',
      'user_id',
      'date_key',
      'source_mode_block_id',
      'goal_id',
      'title',
      'category',
      'color',
      'start_minute',
      'end_minute',
      'status',
      'actual_minutes',
      'moved_to_date',
      'is_overtime',
      'friction_tag',
      'friction_note',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(['is_overtime']),
  },
  habits: {
    sqliteColumns: [
      'id',
      'user_id',
      'title',
      'weekly_target_days',
      'sort_order',
      'archived',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(['archived']),
  },
  habit_logs: {
    sqliteColumns: [
      'id',
      'user_id',
      'habit_id',
      'date_key',
      'completed',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(['completed']),
    naturalKeyColumns: ['habit_id', 'date_key'],
    remoteConflictTarget: 'user_id,habit_id,date_key',
  },
  kaizen_reviews: {
    sqliteColumns: [
      'id',
      'user_id',
      'week_start_key',
      'keep_note',
      'adjust_note',
      'completed_at',
      'updated_at',
      'deleted_at',
    ],
    boolColumns: new Set(),
    naturalKeyColumns: ['week_start_key'],
    remoteConflictTarget: 'user_id,week_start_key',
  },
};

const INTEGER_COLUMNS = new Set([
  'shutdown_minute',
  'sort_order',
  'updated_at',
  'deleted_at',
  'weekly_target',
  'start_minute',
  'end_minute',
  'completed_at',
  'shutdown_completed_at',
  'actual_minutes',
  'weekly_target_days',
]);

function toIntegerValue(raw: unknown, table: SyncTable, col: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid integer value for ${table}.${col}`);
  }
  return Math.trunc(n);
}

/** Convert a SQLite row tuple (matching `spec.sqliteColumns`) into a Postgres JSON object. */
export function sqliteRowToRemote(
  table: SyncTable,
  row: SQLValue[],
  userId: string,
): RemoteRow {
  const spec = TABLE_SPECS[table];
  const out: RemoteRow = {};

  for (let i = 0; i < spec.sqliteColumns.length; i += 1) {
    const col = spec.sqliteColumns[i];
    const remoteCol = spec.sqliteToRemoteColumn?.[col] ?? col;
    const raw = row[i];

    if (col === 'user_id') {
      out[remoteCol] = userId;
    } else if (col === 'weekdays_json') {
      out[remoteCol] = JSON.parse(raw ? String(raw) : '[]') as number[];
    } else if (spec.boolColumns.has(col)) {
      out[remoteCol] = Number(raw ?? 0) !== 0;
    } else if (INTEGER_COLUMNS.has(col)) {
      out[remoteCol] = raw === null || raw === undefined ? null : toIntegerValue(raw, table, col);
    } else {
      out[remoteCol] = raw === null || raw === undefined ? null : String(raw);
    }
  }

  return out;
}

/** Convert a Postgres JSON object into ordered SQLite column values (`spec.sqliteColumns` + `'synced'`). */
export function remoteRowToSqliteParams(table: SyncTable, remote: RemoteRow): SQLValue[] {
  const spec = TABLE_SPECS[table];
  const params: SQLValue[] = [];

  for (const col of spec.sqliteColumns) {
    const remoteCol = spec.sqliteToRemoteColumn?.[col] ?? col;
    const val = remote[remoteCol];

    if (col === 'weekdays_json') {
      const arr = Array.isArray(val) ? val.map((n) => Number(n)) : [];
      params.push(JSON.stringify(arr));
    } else if (spec.boolColumns.has(col)) {
      params.push(val ? 1 : 0);
    } else if (col === 'color') {
      params.push(normalizeBlockColor(val));
    } else if (col === 'sort_order') {
      params.push(val === null || val === undefined ? 0 : toIntegerValue(val, table, col));
    } else if (INTEGER_COLUMNS.has(col)) {
      params.push(val === null || val === undefined ? null : toIntegerValue(val, table, col));
    } else {
      params.push(val === null || val === undefined ? null : String(val));
    }
  }

  params.push('synced');
  return params;
}
