import { collectionLiteral } from '../sql.js';
import { sortExpressions } from './list.js';
import { LIST_RESOURCES } from './resources.js';

/**
 * Collections both servers already index by their sort key in their own
 * migrations: `records_hr_minute_idx` on `(collection, minuteStartUtc)` and
 * `records_activity_started_idx` on `(collection, startedAtUtc)`. Those
 * indexes seek the range and give the order of the leading key; only ties
 * (rows of the same minute or start time) are sorted by id, one group at a
 * time, and the walk still stops with the page. A second index with the id
 * would remove that small sort at the price of a second index write on every
 * heart rate minute, the largest collection, so the servers keep theirs.
 */
export const SERVER_INDEXED: ReadonlySet<string> = new Set(['heart_rate_minute', 'activities']);

/**
 * The indexes the typed list endpoints read through: one partial index per
 * collection over its sort expressions and the id, so the first page and
 * every continuation seek straight to their rows and stop after one page
 * instead of sorting the whole collection. Idempotent (`IF NOT EXISTS`); a
 * server runs them in its own migrations before it mounts the data routes.
 *
 * The expressions are the exact text the queries use: SQLite matches an
 * expression index, and proves a partial index's WHERE, only textually. The
 * leading `collection` column lets the planner seek on the collection with
 * this index too, so it never prefers a `(collection, …)` index of the server
 * that leaves the page to a sort.
 */
export const DATA_API_INDEXES: readonly string[] = LIST_RESOURCES.filter(
  (def) => !SERVER_INDEXED.has(def.collection),
).map(
  (def) =>
    `CREATE INDEX IF NOT EXISTS records_api_${def.collection}_idx ON records ` +
    `(${['collection', ...sortExpressions(def), 'id'].join(', ')}) ` +
    `WHERE collection = ${collectionLiteral(def.collection)}`,
);
