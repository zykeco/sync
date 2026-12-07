import { collectionLiteral } from '../sql.js';
import { sortExpressions } from './list.js';
import { LIST_RESOURCES } from './resources.js';

/**
 * Collections the servers already index by their sort key in their own
 * migrations (`records_hr_minute_idx`, `records_activity_started_idx`): a
 * second index there would double the write cost of the largest collections.
 */
const SERVER_INDEXED = new Set<string>(['heart_rate_minute', 'activities']);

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
