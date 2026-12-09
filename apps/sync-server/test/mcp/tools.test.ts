import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { SCORE_SCALE_NOTE, STORED_SCORE_NOTE } from '@zykeco/sync-protocol';

import type { Db } from '../../src/db/client.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { records } from '../../src/db/schema.js';
import { createPreferencesResolver } from '../../src/mcp/preferences.js';
import { createMcpServer, type JsonRpcResponse } from '../../src/mcp/server.js';
import { buildTools } from '../../src/mcp/tools.js';

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-tools-'));
  const db = createDb(`file:${join(dir, 'tools.db')}`);
  await runMigrations(db);
  return db;
}

function serverFor(db: Db) {
  const preferences = createPreferencesResolver(db);
  return createMcpServer(buildTools(db), { preferences });
}

function put(db: Db, collection: string, id: number | string, payload: Record<string, unknown>) {
  return db.insert(records).values({ collection, id, updatedAt: 1, payloadVersion: 1, payload });
}

// Rows are asserted field by field against fixtures written a few lines above.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function rows(db: Db, name: string, args = {}): Promise<Record<string, any>[]> {
  const res: JsonRpcResponse = await serverFor(db).handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok('result' in res, JSON.stringify(res));
  return (res.result as { structuredContent: { rows: Record<string, unknown>[] } })
    .structuredContent.rows;
}

describe('MCP tools on the data-api read layer', () => {
  it('never asks a client to divide, and says query_collection is unconverted', async () => {
    const db = await fixture();
    const tools = buildTools(db);
    for (const t of tools) assert.doesNotMatch(t.description, /divide/i, t.name);
    const query = tools.find((t) => t.name === 'query_collection');
    assert.ok(query?.description.includes(STORED_SCORE_NOTE));
  });

  it('states the app scale on every typed tool that returns scores', async () => {
    const db = await fixture();
    const byName = new Map(buildTools(db).map((t) => [t.name, t.description]));
    for (const name of [
      'list_daily_metrics',
      'list_sleep_sessions',
      'list_activities',
      'get_activity',
    ]) {
      assert.ok(byName.get(name)?.includes(SCORE_SCALE_NOTE), name);
    }
  });

  it('gives old-app and new-app scores on the app scale', async () => {
    const db = await fixture();
    // An old-app row (integer id, legacy key) and a new-app mirror row (string id) side by side.
    await put(db, 'daily_metrics', 7, {
      isoDate: '2026-08-01',
      metricKey: 'body_load_score',
      value: 54,
    });
    await put(db, 'daily_metrics', 'load_score:2026-08-02', {
      isoDate: '2026-08-02',
      metricKey: 'load_score',
      value: 61,
    });
    // This server keeps stored key spellings (no Load rename); both values come divided by 10.
    const got = await rows(db, 'list_daily_metrics');
    assert.deepEqual(
      got.map((r) => [r.metricKey, r.value, r.valueType]),
      [
        ['load_score', 6.1, 'score'],
        ['body_load_score', 5.4, 'score'],
      ],
    );
  });

  it('fills a page from the rows behind a hidden Ready Score', async () => {
    const db = await fixture();
    await put(db, 'user_profile', 1, { scoreDisplayMode: 'hide', language: 'en' });
    await put(db, 'daily_metrics', 1, { isoDate: '2026-08-02', metricKey: 'ready_score' });
    await put(db, 'daily_metrics', 2, { isoDate: '2026-08-02', metricKey: 'ready_score_7d' });
    await put(db, 'daily_metrics', 3, { isoDate: '2026-08-02', metricKey: 'steps' });
    await put(db, 'daily_metrics', 4, { isoDate: '2026-08-01', metricKey: 'steps' });
    await put(db, 'weekly_metrics', 5, {
      weekStartIsoDate: '2026-07-27',
      metricKey: 'ready_score',
    });
    await put(db, 'weekly_metrics', 6, { weekStartIsoDate: '2026-07-27', metricKey: 'steps' });
    // Not filtered by the read layer, so this one shows the dispatch filter still runs.
    await put(db, 'instant_metrics', 7, { recordedAtUtc: 1, metricKey: 'ready_score' });

    const ids = async (name: string, args = {}) => (await rows(db, name, args)).map((r) => r.id);
    assert.deepEqual(await ids('list_daily_metrics', { limit: 2 }), [3, 4]);
    assert.deepEqual(await ids('list_weekly_metrics'), [6]);
    assert.deepEqual(await ids('query_collection', { collection: 'weekly_metrics' }), [6]);
    assert.deepEqual(await ids('query_collection', { collection: 'instant_metrics' }), []);
  });

  it('keeps metric keys as stored and matches them exactly', async () => {
    const db = await fixture();
    await put(db, 'daily_metrics', 1, { isoDate: '2026-08-02', metricKey: 'body_load_score' });
    await put(db, 'daily_metrics', 2, { isoDate: '2026-08-02', metricKey: 'load_score' });

    const all = await rows(db, 'list_daily_metrics');
    assert.deepEqual(
      all.map((r) => r.metricKey),
      ['body_load_score', 'load_score'],
    );
    const exact = await rows(db, 'list_daily_metrics', { metricKey: 'load_score' });
    assert.deepEqual(
      exact.map((r) => r.id),
      [2],
    );
  });

  it('leaves an instant before the first timezone row undecorated', async () => {
    const db = await fixture();
    await put(db, 'user_timezones', 1, {
      timezone: 'Europe/Berlin',
      utcOffsetMinutes: 60,
      effectiveFrom: Date.UTC(2026, 0, 1),
    });
    await put(db, 'daily_stress_burden', 2, {
      isoDate: '2025-12-31',
      peakScoreUtc: Date.UTC(2025, 11, 31, 12),
    });
    await put(db, 'daily_stress_burden', 3, {
      isoDate: '2026-01-02',
      peakScoreUtc: Date.UTC(2026, 0, 2, 12),
    });

    const burden = await rows(db, 'list_daily_stress_burden');
    assert.deepEqual(
      burden.map((r) => r.peakScoreTz),
      ['2026-01-02T13:00:00+01:00', null],
    );
  });
});
