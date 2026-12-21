import {
  FULL_ACCESS,
  hidesReadyScore,
  type GroupAccess,
  type UserPreferences,
} from '@zykeco/sync-protocol';
import {
  STORE_META_CHANGE_SEQ,
  STORE_META_EPOCH,
  STORE_META_PRUNED_THROUGH,
} from '@zykeco/server-core';

import {
  idOf,
  numberOf,
  parseJsonColumn,
  rowsOf,
  type SqlClient,
  type SqlRow,
  type SqlStatement,
} from '../sql.js';
import { PROFILE_STATEMENT, preferencesOf } from './preferences.js';
import { projectPayload } from './sharing.js';
import { createTimezoneResolver, TIMEZONES_STATEMENT, type TimezoneResolver } from './timezones.js';

/** What every read needs besides its own rows: the user's preferences, profile and zones. */
export interface ReadContext {
  prefs: UserPreferences;
  profile: SqlRow | undefined;
  tz: TimezoneResolver;
  /** Whether the Ready Score is hidden in this snapshot (cursors are bound to it). */
  scoreHidden: boolean;
  /** The reader's effective sharing access; `profile` is already projected through it. */
  access: GroupAccess;
}

export interface ReadOptions {
  timezones?: boolean;
  /**
   * The reader's effective sharing access (default: everything). The profile
   * in the context is projected through it, so its withheld fields (the Daily
   * Log definitions without `logs`) reach no presentation.
   */
  access?: GroupAccess | undefined;
}

/** The profile row with its payload as the reader may see it. */
function projectedProfile(row: SqlRow | undefined, access: GroupAccess): SqlRow | undefined {
  if (!row || access.all) return row;
  const payload = parseJsonColumn(row.payload);
  const projected = projectPayload('user_profile', idOf(row.id), payload, access);
  if (projected === payload) return row;
  return { ...row, payload: projected === null ? '{}' : JSON.stringify(projected) };
}

/** The change feed state, read in the same snapshot as the rows it describes. */
export interface StoreMeta {
  epoch: number;
  head: number;
  prunedThrough: number;
}

export const META_STATEMENT: SqlStatement = {
  sql: 'SELECT key, value FROM store_meta WHERE key IN (?, ?, ?)',
  args: [STORE_META_EPOCH, STORE_META_CHANGE_SEQ, STORE_META_PRUNED_THROUGH],
};

export function storeMetaOf(rows: readonly SqlRow[]): StoreMeta {
  const values = new Map(rows.map((r) => [String(r.key), numberOf(r.value)]));
  return {
    epoch: values.get(STORE_META_EPOCH) ?? 0,
    head: values.get(STORE_META_CHANGE_SEQ) ?? 0,
    prunedThrough: values.get(STORE_META_PRUNED_THROUGH) ?? 0,
  };
}

export interface Snapshot {
  ctx: ReadContext;
  meta: StoreMeta;
  /** The rows of each of the caller's statements, in order. */
  results: SqlRow[][];
}

/**
 * The caller's statements read together with what presenting their rows needs:
 * the profile (preferences, Daily Log definitions) and, when asked for, the
 * timezone history, all in one read transaction. Needs only the `records`
 * table, so it also reads a store without the change feed (MCP on Zyke Cloud
 * reads stores the REST API never opened).
 */
export async function readInContext(
  client: SqlClient,
  statements: readonly SqlStatement[],
  options: ReadOptions = {},
): Promise<{ ctx: ReadContext; results: SqlRow[][] }> {
  const access = options.access ?? FULL_ACCESS;
  const head = [PROFILE_STATEMENT, ...(options.timezones ? [TIMEZONES_STATEMENT] : [])];
  const results = await client.batch([...head, ...statements], 'read');
  const stored = rowsOf(results[0])[0];
  // Preferences are `basics`, which every reader sees: read them from the stored row.
  const prefs = preferencesOf(stored);
  return {
    ctx: {
      prefs,
      profile: projectedProfile(stored, access),
      tz: createTimezoneResolver(options.timezones ? rowsOf(results[1]) : []),
      scoreHidden: hidesReadyScore(prefs),
      access,
    },
    results: results.slice(head.length).map(rowsOf),
  };
}

/**
 * Every read of a request in one read transaction: the profile (preferences,
 * Daily Log definitions), the change feed state, the timezone history when
 * asked for, and the caller's own statements. One snapshot per request is what
 * keeps the score visibility, the rows it filters and the cursor's epoch
 * consistent with each other.
 */
export async function readSnapshot(
  client: SqlClient,
  statements: readonly SqlStatement[],
  options: ReadOptions = {},
): Promise<Snapshot> {
  const { ctx, results } = await readInContext(client, [META_STATEMENT, ...statements], options);
  return { ctx, meta: storeMetaOf(results[0] ?? []), results: results.slice(1) };
}
