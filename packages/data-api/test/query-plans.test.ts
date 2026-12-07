import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { encodeListCursor } from '../src/cursor.js';
import { changesQuery } from '../src/read/changes.js';
import { listResource, type ListParams } from '../src/read/list.js';
import { SERVER_INDEXED } from '../src/read/indexes.js';
import { LIST_RESOURCES } from '../src/read/resources.js';
import { type SqlClient, type SqlStatement } from '../src/sql.js';
import { CLOUD_HR_MINUTE_INDEX, createTestStore } from './harness.js';

interface Step {
  id: number;
  parent: number;
  detail: string;
}

async function plan(
  sql: string,
  args: unknown[],
  extraDdl: readonly string[] = [],
): Promise<Step[]> {
  const store = await createTestStore(extraDdl);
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
function readsInIndexOrder(steps: Step[], allowTieSort: boolean): boolean {
  const read = steps.find((s) => /^(SCAN|SEARCH) records USING (COVERING )?INDEX /.test(s.detail));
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
    ]) {
      const query = changesQuery({
        after: 10,
        collections: options.collections ? [...options.collections] : null,
        withRecords: options.withRecords,
        limit: 101,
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
      for (const order of ['desc', 'asc'] as const) {
        const params: ListParams = { order };
        if (def.range?.required) Object.assign(params, { from: '0', to: '60000' });
        const keys = [...def.sort.map(() => 1), 'id-1'];
        for (const cursor of [undefined, encodeListCursor(def.name, STATE, order, keys)]) {
          const query = await capturedQuery((client) =>
            listResource(client, def, { ...params, cursor }),
          );
          // Self-hosted has only the shared indexes, Zyke Cloud its minute index too.
          for (const [server, extra] of [
            ['self-hosted', []],
            ['zyke-cloud', [CLOUD_HR_MINUTE_INDEX]],
          ] as const) {
            const steps = await plan(query.sql, query.args, extra);
            const text = `${server} ${def.name} ${order} ${cursor ? 'continuation' : 'first page'}\n${steps
              .map((s) => `${s.id} ${s.parent} ${s.detail}`)
              .join('\n')}`;
            assert.ok(readsInIndexOrder(steps, SERVER_INDEXED.has(def.collection)), text);
            // A continuation seeks to its position, it does not walk the pages before it.
            if (cursor) assert.ok(seeksPastCollection(steps), text);
          }
        }
      }
    }
  });
});
