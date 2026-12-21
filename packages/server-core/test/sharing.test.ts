import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';

import {
  accessOfGroups,
  accessOfManifest,
  applySharing,
  FULL_ACCESS,
  groupOfRecord,
  OPTIONAL_SHARING_GROUPS,
  SHARE_EVERYTHING,
  SHARING_RULES,
  type GroupAccess,
  type RecordWrite,
  type SharingManifest,
} from '@zykeco/sync-protocol';

import {
  CHANGE_FEED_INSTALL,
  CHANGE_FEED_MIGRATION,
  CHANGE_FEED_TABLES,
  CHANGE_FEED_UPGRADE_V2,
} from '../src/change-feed.ts';
import {
  enforceSharing,
  filterBatchForSharing,
  metricKeyGroupSql,
  metricKeySql,
  sharingRowCondition,
  type SharingStatement,
} from '../src/sharing.ts';

type Value = string | number | bigint | null;

/** A `records` store on node:sqlite, with the change feed, behind a libsql-style `batch`. */
function createStore(migration: readonly string[] = CHANGE_FEED_MIGRATION) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE records (
    collection text NOT NULL,
    id blob NOT NULL,
    updated_at integer NOT NULL,
    payload_version integer DEFAULT 1 NOT NULL,
    payload text NOT NULL,
    attachment text,
    synced_at integer DEFAULT 0 NOT NULL,
    PRIMARY KEY (collection, id)
  )`);
  for (const sql of migration) db.exec(sql);
  const client = {
    async batch(statements: SharingStatement[], _mode: 'write') {
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => ({
          rowsAffected: Number(db.prepare(s.sql).run(...s.args).changes),
        }));
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
  return {
    db,
    client,
    put(collection: string, id: string | number, payload: unknown, attachment?: unknown) {
      db.prepare(
        'INSERT INTO records (collection, id, updated_at, payload, attachment) VALUES (?, ?, ?, ?, ?)',
      ).run(
        collection,
        id,
        1000,
        JSON.stringify(payload),
        attachment === undefined ? null : JSON.stringify(attachment),
      );
    },
    all(sql: string, ...args: Value[]) {
      return db.prepare(sql).all(...args) as Record<string, unknown>[];
    },
  };
}

const custom = (...groups: string[]): SharingManifest =>
  ({ v: 1, mode: 'custom', groups }) as SharingManifest;

/** Metric keys every rule spelling and edge case produces. */
function metricKeyCorpus(): string[] {
  const keys = new Set<string>([
    'unknown_key',
    'load',
    'load_',
    'load_7d',
    'sleep_7d',
    '_7d',
    'x_7d_30d',
    'sleep_stress',
    'sleep_stress_7d',
    'sleep_score_90d',
    'body_load_score',
    'body_load_target_30d',
    'stress_level',
    'hr_zone_3_minutes',
    'hr_zones',
    'SLEEP_x',
    'sleep*',
    'a:b',
  ]);
  for (const key of Object.keys(SHARING_RULES.metricKeys.keys)) {
    keys.add(key);
    for (const suffix of SHARING_RULES.metricKeys.baselineSuffixes) keys.add(key + suffix);
  }
  for (const [prefix] of SHARING_RULES.metricKeys.prefixes) {
    keys.add(prefix);
    keys.add(`${prefix}x`);
    keys.add(`${prefix}x_7d`);
  }
  return [...keys];
}

describe('metric key SQL', () => {
  it('computes the same group as groupOfRecord for every key, from the payload and from the id', () => {
    const store = createStore();
    const keyed = metricKeyGroupSql(metricKeySql());
    let n = 0;
    for (const key of metricKeyCorpus()) {
      const cases: { id: string | number; payload: unknown }[] = [
        { id: `${key}:2026-12-01`, payload: { metricKey: key } },
        { id: `${key}:2026-12-01`, payload: {} },
        { id: `${key}:x:2026-12-01`, payload: { metricKey: 7 } },
        { id: 'other:2026-12-01', payload: { metricKey: key } },
        { id: n + 1, payload: { metricKey: key } },
      ];
      for (const c of cases) {
        n++;
        store.put('daily_metrics', typeof c.id === 'number' ? c.id : `${c.id}#${n}`, c.payload);
      }
    }
    store.put('daily_metrics', 'no-colon', {});
    store.put('daily_metrics', ':x', {});
    store.put('daily_metrics', 999_999, {});
    const rows = store.all(`SELECT id, payload, ${keyed} AS g FROM records`);
    assert.ok(rows.length > 100);
    for (const row of rows) {
      // The test ids carry `#n` to stay unique; the rule reads up to the last colon.
      const id = typeof row.id === 'string' ? row.id : Number(row.id);
      const expected = groupOfRecord('daily_metrics', id, JSON.parse(String(row.payload)));
      assert.equal(row.g, expected, `${String(row.id)} ${String(row.payload)}`);
    }
  });

  it('reads tombstones by id alone', () => {
    const store = createStore();
    store.put('daily_metrics', 'stress_level:2026-12-01', { metricKey: 'stress_level' });
    store.put('daily_metrics', 'rhr:2026-12-01', { metricKey: 'rhr' });
    store.db.exec('DELETE FROM records');
    const keyed = metricKeyGroupSql(metricKeySql({ payload: 'NULL' }));
    const rows = store.all(`SELECT id, ${keyed} AS g FROM record_tombstones ORDER BY id`);
    assert.deepEqual(
      rows.map((r) => [r.id, r.g]),
      [
        ['rhr:2026-12-01', 'heart'],
        ['stress_level:2026-12-01', 'stress'],
      ],
    );
  });
});

describe('tombstone metric keys (change feed version 2)', () => {
  const tombstoneGroup = metricKeyGroupSql(
    metricKeySql({ payload: 'NULL', metricKey: 'metric_key' }),
  );

  it("keeps the deleted row's key, so a tombstone has the group its row had", () => {
    const store = createStore();
    let n = 0;
    let int = 0;
    for (const key of metricKeyCorpus()) {
      for (const c of [
        { id: `${key}:2026-12-01`, payload: { metricKey: key } },
        { id: `${key}:2026-12-01`, payload: {} },
        { id: 'other:2026-12-01', payload: { metricKey: key } },
        { id: null, payload: { metricKey: key } },
        { id: null, payload: { metricKey: 7 } },
      ]) {
        n++;
        store.put('daily_metrics', c.id === null ? ++int : `${c.id}#${n}`, c.payload);
      }
    }
    store.put('daily_metrics', 'no-colon', {});
    store.put('daily_metrics', 999_999, {});
    const expected = new Map(
      store
        .all('SELECT id, payload FROM records')
        .map((r) => [
          String(r.id),
          groupOfRecord(
            'daily_metrics',
            typeof r.id === 'string' ? r.id : Number(r.id),
            JSON.parse(String(r.payload)),
          ),
        ]),
    );
    store.db.exec('DELETE FROM records');
    const rows = store.all(`SELECT id, metric_key, ${tombstoneGroup} AS g FROM record_tombstones`);
    assert.equal(rows.length, expected.size);
    for (const row of rows) {
      assert.notEqual(row.metric_key, null, 'a version 2 tombstone always has a key column value');
      assert.equal(row.g, expected.get(String(row.id)), String(row.id));
    }
    // Integer ids of the old app: the key came from the payload.
    const legacy = store.all(
      `SELECT metric_key, ${tombstoneGroup} AS g FROM record_tombstones WHERE id = 1`,
    );
    assert.deepEqual(
      legacy.map((r) => [r.metric_key, r.g]),
      [['unknown_key', null]],
    );
  });

  it('writes an empty key for a row that names none, and never fails a delete on its payload', () => {
    const store = createStore();
    store.put('daily_metrics', 41, {});
    store.db
      .prepare(
        "INSERT INTO records (collection, id, updated_at, payload) VALUES ('daily_metrics', 'stress_level:2026-12-02', 1, 'not json')",
      )
      .run();
    store.db.exec('DELETE FROM records');
    const rows = store.all(
      `SELECT id, metric_key, ${tombstoneGroup} AS g FROM record_tombstones ORDER BY change_seq`,
    );
    assert.deepEqual(
      rows.map((r) => [typeof r.id === 'string' ? r.id : Number(r.id), r.metric_key, r.g]),
      [
        [41, '', null],
        ['stress_level:2026-12-02', 'stress_level', 'stress'],
      ],
    );
  });

  it('upgrades a version 1 store in place: old tombstones keep no key, new ones get theirs', () => {
    const store = createStore([...CHANGE_FEED_TABLES, ...CHANGE_FEED_INSTALL]);
    store.put('daily_metrics', 1, { metricKey: 'stress_level' });
    store.put('daily_metrics', 'rhr:2026-12-01', { metricKey: 'rhr' });
    store.put('daily_metrics', 2, { metricKey: 'stress_level' });
    store.db.exec("DELETE FROM records WHERE id IN (1, 'rhr:2026-12-01')");
    for (const sql of CHANGE_FEED_UPGRADE_V2) store.db.exec(sql);
    store.db.exec('DELETE FROM records WHERE id = 2');
    const rows = store.all(
      `SELECT id, metric_key, ${tombstoneGroup} AS g FROM record_tombstones ORDER BY change_seq`,
    );
    assert.deepEqual(
      rows.map((r) => [typeof r.id === 'string' ? r.id : Number(r.id), r.metric_key, r.g]),
      [
        // Written before the upgrade: the id decides, an integer id names no group.
        [1, null, null],
        ['rhr:2026-12-01', null, 'heart'],
        [2, 'stress_level', 'stress'],
      ],
    );
  });
});

describe('sharingRowCondition', () => {
  it('restricts nothing under full access', () => {
    assert.equal(sharingRowCondition(FULL_ACCESS), null);
  });

  it('keeps exactly the records applySharing keeps, for every single group', () => {
    const store = createStore();
    const rows: [string, string | number, unknown][] = [
      ['user_profile', 1, { name: 'Ada' }],
      ['user_timezones', 't1', {}],
      ['sleep_sessions', 's1', {}],
      ['daily_stress_burden', 'd1', {}],
      ['heart_rate_minute', 'h1', {}],
      ['activities', 'a1', {}],
      ['log_entries', 'l1', {}],
      ['assessment_metrics', 'm1', {}],
      ['instant_metrics', 'i1', {}],
      ['spo2_readings', 'o1', {}],
      ['unknown_collection', 'u1', {}],
      ['daily_metrics', 'rhr:2026-12-01', { metricKey: 'rhr' }],
      ['daily_metrics', 'stress_level:2026-12-01', { metricKey: 'stress_level' }],
      ['daily_metrics', 'sleep_stress:2026-12-01', { metricKey: 'sleep_stress' }],
      ['daily_metrics', 'sleep_score:2026-12-01', { metricKey: 'sleep_score' }],
      ['daily_metrics', 'body_load_score:2026-12-01', { metricKey: 'body_load_score' }],
      ['daily_metrics', 'sleep_optimum_s:2026-12-01', {}],
      ['daily_metrics', 'mystery:2026-12-01', { metricKey: 'mystery' }],
      ['daily_metrics', 42, { value: 1 }],
      ['weekly_metrics', 'vo2max:2026-11-30', { metricKey: 'vo2max' }],
      ['weekly_metrics', 'steps:2026-11-30', { metricKey: 'steps' }],
    ];
    for (const [c, id, p] of rows) store.put(c, id, p);
    const accesses: GroupAccess[] = [
      accessOfGroups([]),
      ...OPTIONAL_SHARING_GROUPS.map((g) => accessOfGroups([g])),
      accessOfGroups(['sleep', 'stress']),
    ];
    for (const access of accesses) {
      const condition = sharingRowCondition(access)!;
      const kept = store
        .all(`SELECT collection, id FROM records WHERE ${condition.sql}`, ...condition.args)
        .map((r) => `${String(r.collection)}/${String(r.id)}`)
        .sort();
      const expected = rows
        .filter(([c, id, p]) => applySharing(c, id, { payload: p }, access) !== null)
        .map(([c, id]) => `${c}/${id}`)
        .sort();
      assert.deepEqual(kept, expected, JSON.stringify([...(access.all ? [] : access.groups)]));
    }
  });

  it('accepts other column expressions', () => {
    const condition = sharingRowCondition(accessOfGroups(['sleep']), {
      collection: '+collection',
      payload: 'NULL',
    })!;
    assert.match(condition.sql, /\+collection IN/);
    assert.doesNotMatch(condition.sql, /json_extract\(payload/);
  });
});

describe('enforceSharing', () => {
  function seeded() {
    const store = createStore();
    store.put('user_profile', 1, {
      name: 'Ada',
      customLogDefinitions: '[]',
      favoriteLogDefinitions: null,
    });
    store.put('sleep_sessions', 's1', {
      isoDate: '2026-12-01',
      sleepMeanStress: 31,
      sleepStressBurden: 0.2,
      sleepScore: 80,
    });
    store.put('sleep_sessions', 's2', { isoDate: '2026-12-02', sleepMeanStress: null });
    store.put('activities', 'a1', { loadScore: 50 }, { samples: [1, 2] });
    store.put('daily_stress_burden', 'd1', { isoDate: '2026-12-01' });
    store.put('daily_metrics', 'stress_level:2026-12-01', { metricKey: 'stress_level' });
    store.put('daily_metrics', 'rhr:2026-12-01', { metricKey: 'rhr' });
    store.put('daily_metrics', 'mystery:2026-12-01', { metricKey: 'mystery' });
    store.put('daily_metrics', 7, { value: 1 });
    return store;
  }

  it('changes nothing when everything is shared', async () => {
    const store = seeded();
    assert.deepEqual(await enforceSharing(store.client, SHARE_EVERYTHING), {
      deleted: 0,
      rewritten: 0,
    });
    assert.equal(store.all('SELECT * FROM record_tombstones').length, 0);
  });

  it('deletes withheld records, strips withheld fields in place and is idempotent', async () => {
    const store = seeded();
    const before = store.all('SELECT collection, id, change_seq FROM records');
    const seqOf = (c: string, id: string | number) =>
      before.find((r) => r.collection === c && r.id === id)?.change_seq as number;
    const manifest = custom('sleep', 'heart', 'activity');

    const first = await enforceSharing(store.client, manifest);
    // stress burden, stress metric, unknown metric, integer metric id (no key).
    assert.equal(first.deleted, 4);
    // profile (logs fields), s1 (stress and score fields), a1 (score field and attachment).
    assert.equal(first.rewritten, 3);

    const left = store.all(
      'SELECT collection, id, payload, attachment, updated_at, change_seq FROM records',
    );
    assert.deepEqual(left.map((r) => `${String(r.collection)}/${String(r.id)}`).sort(), [
      'activities/a1',
      'daily_metrics/rhr:2026-12-01',
      'sleep_sessions/s1',
      'sleep_sessions/s2',
      'user_profile/1',
    ]);
    const row = (c: string, id: string | number) =>
      left.find((r) => r.collection === c && r.id === id)!;
    assert.deepEqual(JSON.parse(String(row('sleep_sessions', 's1').payload)), {
      isoDate: '2026-12-01',
      sleepMeanStress: null,
      sleepStressBurden: null,
      sleepScore: null,
    });
    // A field that was absent stays absent; a null one is not rewritten.
    assert.deepEqual(JSON.parse(String(row('sleep_sessions', 's2').payload)), {
      isoDate: '2026-12-02',
      sleepMeanStress: null,
    });
    assert.equal(row('sleep_sessions', 's2').change_seq, seqOf('sleep_sessions', 's2'));
    assert.deepEqual(JSON.parse(String(row('user_profile', 1).payload)), {
      name: 'Ada',
      customLogDefinitions: null,
      favoriteLogDefinitions: null,
    });
    assert.equal(row('activities', 'a1').attachment, null);
    assert.deepEqual(JSON.parse(String(row('activities', 'a1').payload)), { loadScore: null });
    for (const r of left) assert.equal(r.updated_at, 1000);
    // The rewrites went through the change feed's update trigger.
    assert.ok((row('sleep_sessions', 's1').change_seq as number) > seqOf('sleep_sessions', 's1'));

    const tombstones = store
      .all('SELECT collection, id FROM record_tombstones')
      .map((r) => `${String(r.collection)}/${String(r.id)}`)
      .sort();
    assert.deepEqual(tombstones, [
      'daily_metrics/7',
      'daily_metrics/mystery:2026-12-01',
      'daily_metrics/stress_level:2026-12-01',
      'daily_stress_burden/d1',
    ]);

    const head = store.all("SELECT value FROM store_meta WHERE key = 'change_seq'")[0]!.value;
    assert.deepEqual(await enforceSharing(store.client, manifest), { deleted: 0, rewritten: 0 });
    assert.equal(
      store.all("SELECT value FROM store_meta WHERE key = 'change_seq'")[0]!.value,
      head,
    );
  });

  it('gives the same store from any starting point', async () => {
    const narrowedTwice = seeded();
    await enforceSharing(narrowedTwice.client, custom('sleep', 'stress', 'heart', 'activity'));
    await enforceSharing(narrowedTwice.client, custom('sleep', 'heart', 'activity'));
    const direct = seeded();
    await enforceSharing(direct.client, custom('sleep', 'heart', 'activity'));
    const snapshot = (s: ReturnType<typeof seeded>) =>
      s.all('SELECT collection, id, payload, attachment FROM records ORDER BY collection, id');
    assert.deepEqual(snapshot(narrowedTwice), snapshot(direct));
  });

  it('matches applySharing on every record it keeps', async () => {
    const store = seeded();
    const manifest = custom('scores', 'logs');
    const access = accessOfManifest(manifest);
    const before = store.all('SELECT collection, id, payload, attachment FROM records');
    await enforceSharing(store.client, manifest);
    const after = store.all('SELECT collection, id, payload, attachment FROM records');
    for (const r of before) {
      const id = typeof r.id === 'string' ? r.id : Number(r.id);
      const parse = (v: unknown) => (v === null ? null : JSON.parse(String(v)));
      const expected = applySharing(
        String(r.collection),
        id,
        { payload: parse(r.payload), attachment: parse(r.attachment) },
        access,
      );
      const stored = after.find((a) => a.collection === r.collection && a.id === r.id);
      if (expected === null) {
        assert.equal(stored, undefined, `${String(r.collection)}/${String(r.id)}`);
        continue;
      }
      assert.ok(stored);
      assert.deepEqual(
        { payload: parse(stored.payload), attachment: parse(stored.attachment) },
        { payload: expected.payload, attachment: expected.attachment ?? null },
      );
    }
  });
});

describe('filterBatchForSharing', () => {
  const rows = [
    { id: 's1', updatedAt: 1, payloadVersion: 1, payload: { sleepMeanStress: 3, isoDate: 'x' } },
    { id: 's2', updatedAt: 1, payloadVersion: 1, payload: { isoDate: 'y' } },
  ] as unknown as RecordWrite[];

  it('passes everything under a share-everything manifest', () => {
    const out = filterBatchForSharing('sleep_sessions', rows, SHARE_EVERYTHING);
    assert.equal(out.filtered, 0);
    assert.equal(out.rows[0], rows[0]);
  });

  it('strips withheld embedded fields and counts the stripped rows', () => {
    const out = filterBatchForSharing('sleep_sessions', rows, custom('sleep'));
    assert.equal(out.filtered, 1);
    assert.equal(out.rows.length, 2);
    assert.deepEqual(out.rows[0]!.payload, { sleepMeanStress: null, isoDate: 'x' });
    assert.equal(out.rows[1], rows[1]);
  });

  it('drops rows of a withheld group', () => {
    const out = filterBatchForSharing('sleep_sessions', rows, custom('stress'));
    assert.deepEqual(out, { rows: [], filtered: 2 });
    const metrics = [
      { id: 'rhr:2026-12-01', updatedAt: 1, payloadVersion: 1, payload: { metricKey: 'rhr' } },
      { id: 'steps:2026-12-01', updatedAt: 1, payloadVersion: 1, payload: { metricKey: 'steps' } },
    ] as unknown as RecordWrite[];
    const kept = filterBatchForSharing('daily_metrics', metrics, custom('heart'));
    assert.deepEqual(
      kept.rows.map((r) => r.id),
      ['rhr:2026-12-01'],
    );
    assert.equal(kept.filtered, 1);
  });
});
