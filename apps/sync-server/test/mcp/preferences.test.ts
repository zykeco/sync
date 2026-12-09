import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import type { Db } from '../../src/db/client.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { records } from '../../src/db/schema.js';
import { createPreferencesResolver, type PreferencesResolver } from '../../src/mcp/preferences.js';
import { createMcpServer, type JsonRpcResponse } from '../../src/mcp/server.js';
import { buildTools } from '../../src/mcp/tools.js';

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-prefs-'));
  const db = createDb(`file:${join(dir, 'prefs.db')}`);
  await runMigrations(db);
  return db;
}

function serverFor(db: Db) {
  const preferences = createPreferencesResolver(db);
  return createMcpServer(buildTools(db), { preferences });
}

/** Upsert the singleton user_profile record. */
function putProfile(db: Db, payload: Record<string, unknown>) {
  return db
    .insert(records)
    .values({
      collection: 'user_profile',
      id: 1,
      updatedAt: Date.now(),
      payloadVersion: 4,
      payload,
    })
    .onConflictDoUpdate({ target: [records.collection, records.id], set: { payload } });
}

function putDailyMetric(
  db: Db,
  id: number,
  metricKey: string,
  value: number,
  isoDate = '2026-08-01',
) {
  return db.insert(records).values({
    collection: 'daily_metrics',
    id,
    updatedAt: id,
    payloadVersion: 4,
    payload: { isoDate, metricKey, value },
  });
}

const rpc = (server: ReturnType<typeof serverFor>, method: string, params?: unknown) =>
  server.handle({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });

// Results are asserted field by field against fixtures written a few lines
// above, so a loose shape reads better here than narrowing each call site.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = (res: JsonRpcResponse): Record<string, any> => {
  assert.ok('result' in res, `expected success, got ${JSON.stringify(res)}`);
  return res.result as Record<string, unknown>;
};

const call = async (server: ReturnType<typeof serverFor>, name: string, args = {}) =>
  ok(await rpc(server, 'tools/call', { name, arguments: args }));

const PREFS = {
  unitsMeasurement: 'imperial',
  unitsEnergy: 'kj',
  unitsClock: '12h',
  unitsDuration: 'unit',
  weekStartsOn: 'sunday',
  scoreDisplayMode: 'wording',
  language: 'de',
};

describe('createPreferencesResolver', () => {
  it('returns empty preferences when no profile has been synced', async () => {
    const db = await fixture();
    const prefs = await createPreferencesResolver(db).load();
    assert.equal(prefs.units.measurement, null);
    assert.equal(prefs.scoreDisplayMode, null);
  });

  it('narrows a legacy profile that carries no preference fields', async () => {
    const db = await fixture();
    await putProfile(db, { name: 'Ada', birthDate: '1990-01-01' });
    const prefs = await createPreferencesResolver(db).load();
    assert.equal(prefs.units.measurement, null);
  });

  it('reads synced preferences', async () => {
    const db = await fixture();
    await putProfile(db, PREFS);
    const prefs = await createPreferencesResolver(db).load();
    assert.equal(prefs.units.measurement, 'imperial');
    assert.equal(prefs.language, 'de');
  });
});

describe('mcp server preference injection', () => {
  it('adds instructions to initialize once preferences exist', async () => {
    const db = await fixture();
    const server = serverFor(db);

    assert.equal(ok(await rpc(server, 'initialize')).instructions, undefined);

    await putProfile(db, PREFS);
    const withPrefs = ok(await rpc(server, 'initialize'));
    assert.match(withPrefs.instructions, /Convert distances to miles/);
  });

  it('attaches preferences to every tool result', async () => {
    const db = await fixture();
    await putProfile(db, PREFS);
    const server = serverFor(db);

    for (const name of ['list_daily_metrics', 'list_activities', 'get_user_profile']) {
      const result = await call(server, name);
      assert.equal(result.structuredContent.userPreferences.units.measurement, 'imperial');
      assert.match(result.content[1].text, /Honour them in every answer/);
    }
  });

  // The prose must not also be inside content[0], or the client pays twice.
  it('keeps the preference block out of the serialized tool result', async () => {
    const db = await fixture();
    await putProfile(db, PREFS);
    const result = await call(serverFor(db), 'list_daily_metrics');
    assert.deepEqual(JSON.parse(result.content[0].text), { rows: [] });
  });

  it('omits the block entirely when nothing has been synced', async () => {
    const db = await fixture();
    const result = await call(serverFor(db), 'list_daily_metrics');
    assert.equal(result.content.length, 1);
    assert.equal(result.structuredContent.userPreferences, undefined);
  });

  // The server instance is built once in `mcpRoutes()` and outlives every
  // request, so a resolver that cached would be pinned to whatever was true at
  // boot and would never see a preference change again.
  it('reflects a preference change without rebuilding the server', async () => {
    const db = await fixture();
    await putProfile(db, PREFS);
    const server = serverFor(db);

    const before = await call(server, 'list_daily_metrics');
    assert.equal(before.structuredContent.userPreferences.units.measurement, 'imperial');

    await putProfile(db, { ...PREFS, unitsMeasurement: 'metric' });

    const after = await call(server, 'list_daily_metrics');
    assert.equal(after.structuredContent.userPreferences.units.measurement, 'metric');
    assert.equal(ok(await rpc(server, 'initialize')).instructions.includes('miles'), false);
  });
});

describe('hidden Ready Score', () => {
  it('withholds ready_score rows under hide, and only then', async () => {
    const db = await fixture();
    await putDailyMetric(db, 1, 'ready_score', 67);
    await putDailyMetric(db, 2, 'steps', 8000);

    for (const [mode, expected] of [
      ['numbers', ['ready_score', 'steps']],
      ['wording', ['ready_score', 'steps']],
      ['hide', ['steps']],
    ] as const) {
      await putProfile(db, { ...PREFS, scoreDisplayMode: mode });
      const result = await call(serverFor(db), 'list_daily_metrics');
      assert.deepEqual(
        result.structuredContent.rows.map((r: { metricKey: string }) => r.metricKey).sort(),
        [...expected],
        `mode ${mode}`,
      );
    }
  });

  // The profile changes between the preference read and the tool's own read:
  // the spy hands out the profile as it was, then writes the other mode. Rows,
  // page size, guidance and `userPreferences` must all follow one snapshot.
  describe('when the profile changes between two reads', () => {
    function flippingServer(db: Db, to: 'hide' | 'numbers') {
      const real = createPreferencesResolver(db);
      const spy = {
        loads: 0,
        async load() {
          spy.loads += 1;
          const before = await real.load();
          await putProfile(db, { ...PREFS, scoreDisplayMode: to });
          return before;
        },
      } satisfies PreferencesResolver & { loads: number };
      return { spy, server: createMcpServer(buildTools(db), { preferences: spy }) };
    }

    async function seed(db: Db, mode: 'hide' | 'numbers') {
      await putDailyMetric(db, 1, 'ready_score', 67);
      await putDailyMetric(db, 2, 'steps', 8000);
      await putDailyMetric(db, 3, 'steps', 7000, '2026-07-31');
      await putProfile(db, { ...PREFS, scoreDisplayMode: mode });
    }

    it('keeps a hidden score hidden and the page full', async () => {
      const db = await fixture();
      await seed(db, 'hide');
      const { spy, server } = flippingServer(db, 'numbers');

      const result = await call(server, 'list_daily_metrics', { limit: 2 });
      assert.deepEqual(
        result.structuredContent.rows.map((r: { id: number }) => r.id),
        [2, 3],
      );
      assert.equal(result.structuredContent.userPreferences.scoreDisplayMode, 'hide');
      assert.match(result.content[1].text, /hidden the Ready Score/);
      assert.equal(spy.loads, 0);
    });

    it('shows the score the guidance allows', async () => {
      const db = await fixture();
      await seed(db, 'numbers');
      const { spy, server } = flippingServer(db, 'hide');

      const result = await call(server, 'list_daily_metrics', { limit: 2 });
      assert.deepEqual(
        result.structuredContent.rows.map((r: { id: number }) => r.id),
        [1, 2],
      );
      assert.equal(result.structuredContent.userPreferences.scoreDisplayMode, 'numbers');
      assert.match(result.content[1].text, /on the scale the app shows \(e\.g\. 7\.1\)/);
      assert.equal(spy.loads, 0);
    });
  });

  it('returns raw scores from query_collection with guidance that says not to quote them', async () => {
    const db = await fixture();
    await putProfile(db, { scoreDisplayMode: 'numbers', language: 'en' });
    await putDailyMetric(db, 1, 'ready_score', 71);
    const server = serverFor(db);

    const raw = await call(server, 'query_collection', { collection: 'daily_metrics' });
    assert.deepEqual(
      raw.structuredContent.rows.map((r: { value: number }) => r.value),
      [71],
    );
    assert.match(
      raw.content[1].text,
      /query_collection returns stored values, not on that scale: never quote a score from its results/,
    );

    const typed = await call(server, 'list_daily_metrics');
    assert.deepEqual(
      typed.structuredContent.rows.map((r: { value: number }) => r.value),
      [7.1],
    );
  });

  it('withholds them from the generic query_collection too', async () => {
    const db = await fixture();
    await putDailyMetric(db, 1, 'ready_score', 67);
    await putProfile(db, { ...PREFS, scoreDisplayMode: 'hide' });

    const result = await call(serverFor(db), 'query_collection', { collection: 'daily_metrics' });
    assert.deepEqual(result.structuredContent.rows, []);
  });
});

describe('get_user_preferences', () => {
  it('returns the normalized view and its guidance', async () => {
    const db = await fixture();
    await putProfile(db, { ...PREFS, prefMeasurement: 'default', pinnedMetrics: '["rhr"]' });

    const { structuredContent } = await call(serverFor(db), 'get_user_preferences');
    assert.equal(structuredContent.synced, true);
    assert.equal(structuredContent.preferences.units.measurement, 'imperial');
    assert.deepEqual(structuredContent.preferences.pinnedMetrics, ['rhr']);
    // The raw `'default'` choice is device-local and deliberately not surfaced.
    assert.equal(structuredContent.preferences.rawUnits, undefined);
    assert.match(structuredContent.instructions, /never the numeric value/);
  });

  it('reports synced=false and empty guidance for a legacy profile', async () => {
    const db = await fixture();
    await putProfile(db, { name: 'Ada' });

    const { structuredContent } = await call(serverFor(db), 'get_user_preferences');
    assert.equal(structuredContent.synced, false);
    assert.equal(structuredContent.instructions, '');
  });
});
