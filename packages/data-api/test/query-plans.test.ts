import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readUserPreferences } from '@zykeco/sync-protocol';

import { changesQuery } from '../src/read/changes.js';
import { hiddenScoreFilter, hiddenScoreIdFilter } from '../src/read/preferences.js';
import { jx } from '../src/sql.js';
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

describe('query plans', () => {
  // A full read after a 410 walks the whole feed page by page: each page must
  // read only its own rows, or that read is quadratic in the store size.
  it('merges the change feed over both change_seq indexes, with or without filters', async () => {
    const hide = readUserPreferences({ scoreDisplayMode: 'hide' });
    for (const options of [
      { collections: null, withRecords: false, hide: false },
      { collections: ['daily_metrics', 'activities'] as const, withRecords: true, hide: true },
    ]) {
      const query = changesQuery({
        after: 10,
        collections: options.collections ? [...options.collections] : null,
        withRecords: options.withRecords,
        hiddenRecords: options.hide ? hiddenScoreFilter(hide, jx('metricKey')) : null,
        hiddenIds: options.hide ? hiddenScoreIdFilter(hide) : null,
        limit: 101,
      });
      const steps = await plan(query.sql, query.args);
      const text = steps.map((s) => `${s.id} ${s.parent} ${s.detail}`).join('\n');
      assert.ok(walksIndexInOrder(steps, 'records', 'records_change_seq_idx'), text);
      assert.ok(walksIndexInOrder(steps, 'record_tombstones', 'record_tombstones_seq_idx'), text);
    }
  });

  it('reads a heart rate window through the minute index', async () => {
    const msu = jx('minuteStartUtc');
    const steps = await plan(
      `SELECT id FROM records WHERE collection = ? AND ${msu} IS NOT NULL AND ${msu} >= ? AND ${msu} < ? ` +
        `ORDER BY ${msu} DESC, id DESC LIMIT ?`,
      ['heart_rate_minute', 0, 60_000, 101],
    );
    assert.ok(steps.some((s) => s.detail.includes('USING INDEX records_hr_minute_idx')));
  });
});
