import { COLLECTIONS } from '@zykeco/sync-protocol';

import { jx, numberOf, type SqlClient } from '../sql.js';
import { readSnapshot } from './context.js';
import { hiddenScoreFilter } from './preferences.js';
import { LIST_RESOURCES } from './resources.js';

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

/** Every collection with its record count (hidden scores not counted). */
export async function listCollections(client: SqlClient): Promise<CollectionInfo[]> {
  const counted =
    "CASE WHEN collection IN ('daily_metrics', 'weekly_metrics') " +
    `THEN (${hiddenScoreFilter(jx('metricKey'))}) ELSE 1 END`;
  const { results } = await readSnapshot(client, [
    { sql: `SELECT collection, sum(${counted}) AS n FROM records GROUP BY collection`, args: [] },
  ]);
  const counts = new Map((results[0] ?? []).map((r) => [String(r.collection), numberOf(r.n)]));
  return COLLECTIONS.map((name) => ({
    name,
    count: counts.get(name) ?? 0,
    path: TYPED_PATHS.get(name) ?? `/v1/data/records/${name}`,
  }));
}
