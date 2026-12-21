import { COLLECTIONS, FULL_ACCESS, type GroupAccess } from '@zykeco/sync-protocol';

import { jx, numberOf, type SqlClient } from '../sql.js';
import { readSnapshot } from './context.js';
import { hiddenScoreFilter } from './preferences.js';
import { LIST_RESOURCES } from './resources.js';
import { rowCondition } from './sharing.js';

export interface CollectionInfo {
  name: string;
  count: number;
  /** The typed resource of the collection, or its raw records path. */
  path: string;
}

const TYPED_PATHS = new Map<string, string>([
  ...LIST_RESOURCES.map((d): [string, string] => [d.collection, `/v1/data/${d.name}`]),
  ['user_profile', '/v1/data/profile'],
]);

/**
 * Every collection with its record count: hidden scores and records `access`
 * withholds are not counted (a collection the reader may not see counts 0).
 */
export async function listCollections(
  client: SqlClient,
  access: GroupAccess = FULL_ACCESS,
): Promise<CollectionInfo[]> {
  const visible =
    "CASE WHEN collection IN ('daily_metrics', 'weekly_metrics') " +
    `THEN (${hiddenScoreFilter(jx('metricKey'))}) ELSE 1 END`;
  const shared = rowCondition(access);
  const counted = shared ? `(${visible}) AND coalesce(${shared.sql}, 0)` : visible;
  const { results } = await readSnapshot(client, [
    {
      sql: `SELECT collection, sum(${counted}) AS n FROM records GROUP BY collection`,
      args: shared?.args ?? [],
    },
  ]);
  const counts = new Map((results[0] ?? []).map((r) => [String(r.collection), numberOf(r.n)]));
  return COLLECTIONS.map((name) => ({
    name,
    count: counts.get(name) ?? 0,
    path: TYPED_PATHS.get(name) ?? `/v1/data/records/${name}`,
  }));
}
