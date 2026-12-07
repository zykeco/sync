import { COLLECTIONS, hidesReadyScore } from '@zykeco/sync-protocol';

import { numberOf, rowsOf, type SqlClient } from '../sql.js';
import { loadReadContext } from './context.js';
import { LIST_RESOURCES } from './resources.js';
import { hiddenScoreFilter } from './preferences.js';
import { jx } from '../sql.js';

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
  const ctx = await loadReadContext(client);
  const hidden = hiddenScoreFilter(ctx.prefs, jx('metricKey'));
  const counted =
    hidesReadyScore(ctx.prefs) && hidden
      ? `CASE WHEN collection IN ('daily_metrics', 'weekly_metrics') THEN (${hidden}) ELSE 1 END`
      : '1';
  const [result] = await client.batch(
    [
      {
        sql: `SELECT collection, sum(${counted}) AS n FROM records GROUP BY collection`,
        args: [],
      },
    ],
    'read',
  );
  const counts = new Map(rowsOf(result).map((r) => [String(r.collection), numberOf(r.n)]));
  return COLLECTIONS.map((name) => ({
    name,
    count: counts.get(name) ?? 0,
    path: TYPED_PATHS.get(name) ?? `/v1/data/records/${name}`,
  }));
}
