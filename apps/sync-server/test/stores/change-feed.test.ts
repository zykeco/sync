import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { Client } from '@libsql/client';
import { DATA_API_INDEXES } from '@zykeco/data-api';
import {
  CHANGE_FEED_INSTALL,
  CHANGE_FEED_MIGRATION,
  CHANGE_FEED_PRUNE_TOMBSTONES,
  CHANGE_FEED_V2_INSTALL,
  type RecordsStore,
} from '@zykeco/server-core';
import { migrate } from 'drizzle-orm/libsql/migrator';

import { createDb, type Db } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createRecordsStore } from '../../src/stores/records.js';

/** The `records` table as migrations 0000 to 0002 leave it: the hosted backend's starting point too. */
const PRE_FEED_RECORDS_DDL = `CREATE TABLE records (
  collection text NOT NULL,
  id blob NOT NULL,
  updated_at integer NOT NULL,
  payload_version integer DEFAULT 1 NOT NULL,
  payload text NOT NULL,
  attachment text,
  synced_at integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (collection, id)
)`;

const MIGRATION_FILE = fileURLToPath(
  new URL('../../drizzle/0003_change-feed.sql', import.meta.url),
);
const V2_MIGRATION_FILE = fileURLToPath(
  new URL('../../drizzle/0004_tombstone-metric-key.sql', import.meta.url),
);
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Clients and temp directories a test opened; closed and removed after each test. */
const opened: Array<{ client: Client; dir: string }> = [];

function cleanup(): void {
  for (const { client, dir } of opened.splice(0)) {
    client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function openDb(): Db {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-feed-'));
  const db = createDb(`file:${join(dir, 'sync.db')}`);
  opened.push({ client: db.$client, dir });
  return db;
}

/** A store migrated by the server's own Drizzle migrations. */
async function migratedStore(): Promise<{ db: Db; client: Client }> {
  const db = openDb();
  await runMigrations(db);
  return { db, client: db.$client };
}

/**
 * A bare `records` table upgraded with `CHANGE_FEED_MIGRATION` and the REST
 * read indexes (`DATA_API_INDEXES`), as the hosted backend's `ensureChangeFeed` does.
 */
async function rawStore(
  before: (client: Client) => Promise<void> = async () => {},
): Promise<{ db: Db; client: Client }> {
  const db = openDb();
  const client = db.$client;
  await client.execute(PRE_FEED_RECORDS_DDL);
  await before(client);
  await client.batch([...CHANGE_FEED_MIGRATION, ...DATA_API_INDEXES], 'write');
  return { db, client };
}

function row(id: number | string, updatedAt: number, payload: Record<string, unknown> = {}) {
  return { id, updatedAt, payloadVersion: 1, payload, attachment: null };
}

async function seqOf(client: Client, collection: string, id: number | string): Promise<number> {
  const result = await client.execute({
    sql: 'SELECT change_seq FROM records WHERE collection = ? AND id = ?',
    args: [collection, id],
  });
  return Number(result.rows[0]?.change_seq);
}

async function meta(client: Client, key: string): Promise<number | undefined> {
  const result = await client.execute({
    sql: 'SELECT value FROM store_meta WHERE key = ?',
    args: [key],
  });
  const value = result.rows[0]?.value;
  return value === undefined ? undefined : Number(value);
}

async function tombstones(client: Client): Promise<Array<{ id: unknown; changeSeq: number }>> {
  const result = await client.execute(
    'SELECT id, change_seq FROM record_tombstones ORDER BY change_seq',
  );
  return result.rows.map((r) => ({ id: r.id, changeSeq: Number(r.change_seq) }));
}

const variants: Array<[string, () => Promise<{ db: Db; client: Client }>]> = [
  ['Drizzle migrations (self-hosted)', migratedStore],
  ['CHANGE_FEED_MIGRATION on a bare table (hosted)', () => rawStore()],
];

for (const [name, open] of variants) {
  describe(`change feed: ${name}`, () => {
    afterEach(cleanup);

    let store: RecordsStore;
    let client: Client;

    async function fresh(): Promise<void> {
      const opened = await open();
      store = createRecordsStore(opened.db);
      client = opened.client;
    }

    test('a fresh store starts at sequence 0 with an epoch', async () => {
      await fresh();
      assert.equal(await meta(client, 'change_seq'), 0);
      assert.equal(await meta(client, 'pruned_through'), 0);
      const epoch = await meta(client, 'epoch');
      assert.ok(epoch !== undefined && epoch >= 1 && Number.isSafeInteger(epoch));
    });

    test('inserts get increasing sequences and the counter follows', async () => {
      await fresh();
      await store.upsertBatch('daily_metrics', [row(1, 10), row(2, 10)], 1000);
      await store.upsertBatch('sleep_sessions', [row('a', 10)], 2000);
      const seqs = [
        await seqOf(client, 'daily_metrics', 1),
        await seqOf(client, 'daily_metrics', 2),
        await seqOf(client, 'sleep_sessions', 'a'),
      ];
      assert.deepEqual(
        [...seqs].sort((a, b) => a - b),
        [1, 2, 3],
      );
      assert.equal(seqs[2], 3);
      assert.equal(await meta(client, 'change_seq'), 3);
    });

    test('a write the LWW guard skips does not advance the sequence', async () => {
      await fresh();
      await store.upsertBatch('daily_metrics', [row(1, 2000, { v: 'new' })], 1000);
      const stored = await store.upsertBatch('daily_metrics', [row(1, 1000, { v: 'old' })], 2000);
      assert.deepEqual(stored, []);
      assert.equal(await seqOf(client, 'daily_metrics', 1), 1);
      assert.equal(await meta(client, 'change_seq'), 1);
    });

    test('an accepted update moves the row to the next sequence', async () => {
      await fresh();
      await store.upsertBatch('daily_metrics', [row(1, 10), row(2, 10)], 1000);
      await store.upsertBatch('daily_metrics', [row(1, 20, { v: 2 })], 2000);
      assert.equal(await seqOf(client, 'daily_metrics', 1), 3);
      assert.equal(await seqOf(client, 'daily_metrics', 2), 2);
      assert.equal(await meta(client, 'change_seq'), 3);
    });

    test('a delete leaves a tombstone, inserting the key again removes it', async () => {
      await fresh();
      await store.upsertBatch('activities', [row('x', 10), row('y', 10)], 1000);
      const deleted = await store.deleteBatch('activities', ['x', 'missing']);
      assert.deepEqual(deleted, ['x']);
      assert.deepEqual(await tombstones(client), [{ id: 'x', changeSeq: 3 }]);
      assert.equal(await meta(client, 'change_seq'), 3);

      await store.upsertBatch('activities', [row('x', 20)], 2000);
      assert.deepEqual(await tombstones(client), []);
      assert.equal(await seqOf(client, 'activities', 'x'), 4);
    });

    test("a tombstone keeps the deleted row's metric key", async () => {
      await fresh();
      await store.upsertBatch(
        'daily_metrics',
        [row(7, 10, { metricKey: 'stress_level' }), row('rhr:2026-12-01', 10, {}), row(8, 10, {})],
        1000,
      );
      await store.deleteBatch('daily_metrics', [7, 'rhr:2026-12-01', 8]);
      const result = await client.execute(
        'SELECT id, metric_key FROM record_tombstones ORDER BY change_seq',
      );
      assert.deepEqual(
        result.rows.map((r) => [r.id, r.metric_key]),
        [
          [7, 'stress_level'],
          ['rhr:2026-12-01', 'rhr'],
          [8, ''],
        ],
      );
    });

    test('integer and string ids keep their own tombstones', async () => {
      await fresh();
      await store.upsertBatch('log_entries', [row(5, 10), row('5', 10)], 1000);
      await store.deleteBatch('log_entries', [5]);
      const left = await tombstones(client);
      assert.equal(left.length, 1);
      assert.equal(left[0]!.id, 5);
      assert.equal(await seqOf(client, 'log_entries', '5'), 2);
    });

    test('a wipe writes no tombstones, clears old ones and draws a new epoch', async () => {
      await fresh();
      await store.upsertBatch('daily_metrics', [row(1, 10), row(2, 10), row(3, 10)], 1000);
      await store.deleteBatch('daily_metrics', [3]);
      const epochBefore = await meta(client, 'epoch');
      const counterBefore = await meta(client, 'change_seq');

      const deleted = await store.wipeAll();

      assert.equal(deleted, 2);
      assert.deepEqual(await tombstones(client), []);
      assert.notEqual(await meta(client, 'epoch'), epochBefore);
      assert.equal(await meta(client, 'change_seq'), counterBefore);
      assert.equal(await meta(client, 'wiping'), undefined);

      await store.upsertBatch('daily_metrics', [row(9, 10)], 2000);
      assert.equal(await seqOf(client, 'daily_metrics', 9), counterBefore! + 1);
      await store.deleteBatch('daily_metrics', [9]);
      assert.equal((await tombstones(client)).length, 1);
    });

    test('pruning drops old tombstones and remembers the highest pruned sequence', async () => {
      await fresh();
      await store.upsertBatch('daily_metrics', [row(1, 10), row(2, 10), row(3, 10)], 1000);
      await store.deleteBatch('daily_metrics', [1]);
      await store.deleteBatch('daily_metrics', [2]);
      await client.execute(
        "UPDATE record_tombstones SET deleted_at = 100 WHERE id IN (1, 2) AND collection = 'daily_metrics'",
      );
      await store.deleteBatch('daily_metrics', [3]);

      const cutoff = 1000;
      await client.batch(
        CHANGE_FEED_PRUNE_TOMBSTONES.map((sql) => ({ sql, args: [cutoff] })),
        'write',
      );

      assert.deepEqual(
        (await tombstones(client)).map((t) => t.id),
        [3],
      );
      assert.equal(await meta(client, 'pruned_through'), 5);
    });
  });
}

describe('change feed: backfill and parity', () => {
  afterEach(cleanup);

  test('rows written before the feed existed get sequences in arrival order', async () => {
    const { client } = await rawStore(async (c) => {
      const insert = 'INSERT INTO records (collection, id, updated_at, payload, synced_at) VALUES ';
      await c.execute(`${insert} ('sleep_sessions', 'b', 1, '{}', 200)`);
      await c.execute(`${insert} ('daily_metrics', 2, 1, '{}', 100)`);
      await c.execute(`${insert} ('daily_metrics', 1, 1, '{}', 100)`);
      await c.execute(`${insert} ('activities', 'z', 1, '{}', 0)`);
    });

    assert.equal(await seqOf(client, 'activities', 'z'), 1);
    assert.equal(await seqOf(client, 'daily_metrics', 1), 2);
    assert.equal(await seqOf(client, 'daily_metrics', 2), 3);
    assert.equal(await seqOf(client, 'sleep_sessions', 'b'), 4);
    assert.equal(await meta(client, 'change_seq'), 4);
  });

  test('the Drizzle migration appends CHANGE_FEED_INSTALL verbatim', () => {
    const migration = readFileSync(MIGRATION_FILE, 'utf8');
    const statements = migration.split('--> statement-breakpoint').map((s) => s.trim());
    for (const statement of CHANGE_FEED_INSTALL) {
      assert.ok(
        statements.some((s) => s.endsWith(`${statement};`)),
        `missing from 0003_change-feed.sql:\n${statement}`,
      );
    }
  });

  test('the Drizzle migration of version 2 appends CHANGE_FEED_V2_INSTALL verbatim', () => {
    const migration = readFileSync(V2_MIGRATION_FILE, 'utf8');
    const statements = migration.split('--> statement-breakpoint').map((s) => s.trim());
    for (const statement of CHANGE_FEED_V2_INSTALL) {
      assert.ok(
        statements.some((s) => s.endsWith(`${statement};`)),
        `missing from 0004_tombstone-metric-key.sql:\n${statement}`,
      );
    }
  });

  test('a store of version 1 upgrades in place: old tombstones keep no key, new ones get theirs', async () => {
    // The migrations up to 0003 alone: a database of a server before version 2.
    const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-feed-v1-'));
    try {
      const folder = join(dir, 'drizzle');
      cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
      const journalFile = join(folder, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: unknown[] };
      writeFileSync(
        journalFile,
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, 4) }),
      );
      const db = openDb();
      await migrate(db, { migrationsFolder: folder });
      const client = db.$client;
      const store = createRecordsStore(db);
      await store.upsertBatch(
        'daily_metrics',
        [row(1, 10, { metricKey: 'stress_level' }), row(2, 10, { metricKey: 'stress_level' })],
        1000,
      );
      await store.deleteBatch('daily_metrics', [1]);

      await runMigrations(db);
      await store.deleteBatch('daily_metrics', [2]);
      const result = await client.execute(
        'SELECT id, metric_key FROM record_tombstones ORDER BY change_seq',
      );
      assert.deepEqual(
        result.rows.map((r) => [r.id, r.metric_key]),
        [
          [1, null],
          [2, 'stress_level'],
        ],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('both ways of installing the feed produce the same structure', async () => {
    const migrated = (await migratedStore()).client;
    const raw = (await rawStore()).client;

    async function describeSchema(c: Client) {
      const tables = ['records', 'record_tombstones', 'store_meta'];
      const out: Record<string, unknown> = {};
      for (const table of tables) {
        const columns = await c.execute(`PRAGMA table_info(${table})`);
        out[`${table}.columns`] = columns.rows.map((r) => [
          r.name,
          String(r.type).toLowerCase(),
          r.notnull,
          r.dflt_value,
          r.pk,
        ]);
        const indexes = await c.execute(`PRAGMA index_list(${table})`);
        const named = [];
        for (const index of indexes.rows) {
          if (String(index.name).startsWith('sqlite_autoindex')) continue;
          if (
            String(index.name).startsWith('records_hr_') ||
            String(index.name).startsWith('records_activity_')
          )
            continue;
          const info = await c.execute(`PRAGMA index_info(${String(index.name)})`);
          named.push([index.name, info.rows.map((r) => r.name)]);
        }
        out[`${table}.indexes`] = named.sort();
      }
      const triggers = await c.execute(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
      );
      out.triggers = triggers.rows.map((r) => [r.name, r.sql]);
      return out;
    }

    assert.deepEqual(await describeSchema(migrated), await describeSchema(raw));
  });
});
