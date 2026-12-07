import type { UserPreferences } from '@zykeco/sync-protocol';
import {
  STORE_META_CHANGE_SEQ,
  STORE_META_EPOCH,
  STORE_META_PRUNED_THROUGH,
} from '@zykeco/server-core';

import { numberOf, rowsOf, type SqlClient, type SqlRow, type SqlStatement } from '../sql.js';
import { PROFILE_STATEMENT, preferencesOf } from './preferences.js';
import { createTimezoneResolver, TIMEZONES_STATEMENT, type TimezoneResolver } from './timezones.js';

/** What every read needs besides its own rows: the user's preferences, profile and zones. */
export interface ReadContext {
  prefs: UserPreferences;
  profile: SqlRow | undefined;
  tz: TimezoneResolver;
}

export async function loadReadContext(
  client: SqlClient,
  options: { timezones?: boolean } = {},
): Promise<ReadContext> {
  const statements = [PROFILE_STATEMENT, ...(options.timezones ? [TIMEZONES_STATEMENT] : [])];
  const [profile, zones] = await client.batch(statements, 'read');
  const profileRow = rowsOf(profile)[0];
  return {
    prefs: preferencesOf(profileRow),
    profile: profileRow,
    tz: createTimezoneResolver(rowsOf(zones)),
  };
}

/** The change feed state, read in the same batch as the rows it describes. */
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
