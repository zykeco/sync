import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { accessOfGroups, allowsGroup, FULL_ACCESS, type GroupAccess } from '@zykeco/sync-protocol';
import { collectionGroup } from '@zykeco/server-core';

import { encodeListCursor } from '../src/cursor.js';
import { changesQuery } from '../src/read/changes.js';
import { listResource, type ListParams } from '../src/read/list.js';
import { SERVER_INDEXED } from '../src/read/indexes.js';
import { LIST_RESOURCES } from '../src/read/resources.js';
import { accessFingerprint } from '../src/read/sharing.js';
import { type SqlClient, type SqlStatement } from '../src/sql.js';
import { createTestStore } from './harness.js';

interface Step {
  id: number;
  parent: number;
  detail: string;
}

async function plan(sql: string, args: unknown[]): Promise<Step[]> {
  const store = await createTestStore();
  try {
    const result = await store.client.execute({
      sql: `EXPLAIN QUERY PLAN ${sql}`,
      args: args as never,
    });
    return result.rows.map((r) => ({
      id: Number(r.id),
      parent: Number(r.parent),
      detail: String(r.detail),
    }));
  } finally {
    store.close();
  }
}

/**
 * The table is read through the index in index order, with no sort of its own:
 * the arm's `LIMIT` then stops the walk after one page.
 */
function walksIndexInOrder(steps: Step[], table: string, index: string): boolean {
  const search = steps.find((s) => s.detail.startsWith(`SEARCH ${table} USING INDEX ${index}`));
  if (!search) return false;
  return !steps.some((s) => s.parent === search.parent && s.detail.includes('TEMP B-TREE'));
}

const STATE = { epoch: 0, scoreHidden: false };

/** Full access, and a reader of a few groups (the sharing condition joins the WHERE). */
const ACCESSES: GroupAccess[] = [FULL_ACCESS, accessOfGroups(['sleep', 'stress', 'scores'])];

/** The sort indexes both servers ship in their own migrations, by collection. */
const SHIPPED_INDEXES = new Map([
  ['heart_rate_minute', 'records_hr_minute_idx'],
  ['activities', 'records_activity_started_idx'],
]);

/** The rows query a read sends, captured from its snapshot batch (the last statement). */
async function capturedQuery(read: (client: SqlClient) => Promise<unknown>): Promise<SqlStatement> {
  let captured: SqlStatement | undefined;
  const client: SqlClient = {
    async batch(statements) {
      captured = statements.at(-1);
      return statements.map(() => ({ rows: [] }));
    },
  };
  await read(client);
  if (!captured) throw new Error('no statement captured');
  return captured;
}

/**
 * `records` is read through an index with no sort of its own. A collection
 * read through a server's `(collection, key)` index (no id) may sort the ties
 * on the id: SQLite's right-part sort works one group of equal keys at a time
 * and stops with the page. A sort of the whole result never passes.
 */
function readsInIndexOrder(steps: Step[], index: string, allowTieSort: boolean): boolean {
  const read = steps.find((s) =>
    new RegExp(`^(SCAN|SEARCH) records USING (COVERING )?INDEX ${index}\\b`).test(s.detail),
  );
  if (!read) return false;
  return !steps.some(
    (s) =>
      s.detail.includes('TEMP B-TREE') &&
      !(allowTieSort && s.detail === 'USE TEMP B-TREE FOR RIGHT PART OF ORDER BY'),
  );
}

/** The index read is bounded by a sort key, not just the collection. */
function seeksPastCollection(steps: Step[]): boolean {
  return steps.some((s) =>
    /^SEARCH records USING (COVERING )?INDEX \S+ \(collection=\? AND <expr>[<>]/.test(s.detail),
  );
}

describe('query plans', () => {
  // A full read after a 410 walks the whole feed page by page: each page must
  // read only its own rows, or that read is quadratic in the store size.
  it('merges the change feed over both change_seq indexes, with or without filters', async () => {
    for (const options of [
      { collections: null, withRecords: false },
      { collections: ['daily_metrics', 'activities'] as const, withRecords: true },
      { collections: null, withRecords: true, access: ACCESSES[1] },
    ]) {
      const query = changesQuery({
        after: 10,
        collections: options.collections ? [...options.collections] : null,
        withRecords: options.withRecords,
        limit: 101,
        access: options.access,
      });
      const steps = await plan(query.sql, query.args);
      const text = steps.map((s) => `${s.id} ${s.parent} ${s.detail}`).join('\n');
      assert.ok(walksIndexInOrder(steps, 'records', 'records_change_seq_idx'), text);
      assert.ok(walksIndexInOrder(steps, 'record_tombstones', 'record_tombstones_seq_idx'), text);
    }
  });

  // Without a read index a list sorts its whole collection for every page, and
  // a continuation deep into the history pays that again and again.
  it('reads every typed list, first page and continuation, through an index in order', async () => {
    for (const def of LIST_RESOURCES) {
      for (const [order, access] of ACCESSES.flatMap((a) =>
        (['desc', 'asc'] as const).map((o) => [o, a] as const),
      )) {
        // A collection the reader may not read is refused before any query.
        const group = collectionGroup(def.collection);
        if (group !== null && !allowsGroup(access, group)) continue;
        const params: ListParams = { order };
        if (def.range?.required) Object.assign(params, { from: '0', to: '60000' });
        const keys = [...def.sort.map(() => 1), 'id-1'];
        const state = { ...STATE, access: accessFingerprint(access) };
        for (const cursor of [undefined, encodeListCursor(def.name, state, order, keys)]) {
          const query = await capturedQuery((client) =>
            listResource(client, def, { ...params, cursor }, access),
          );
          const steps = await plan(query.sql, query.args);
          const text = `${def.name} ${order} ${cursor ? 'continuation' : 'first page'} ${accessFingerprint(access)}\n${steps
            .map((s) => `${s.id} ${s.parent} ${s.detail}`)
            .join('\n')}`;
          // The shipped schema: a server's own index where it has one, ours elsewhere.
          const serverIndexed = SERVER_INDEXED.has(def.collection);
          const index = SHIPPED_INDEXES.get(def.collection) ?? `records_api_${def.collection}_idx`;
          assert.equal(serverIndexed, SHIPPED_INDEXES.has(def.collection), def.collection);
          assert.ok(readsInIndexOrder(steps, index, serverIndexed), text);
          // A continuation seeks to its position, it does not walk the pages before it.
          if (cursor) assert.ok(seeksPastCollection(steps), text);
        }
      }
    }
  });
});
