/**
 * Record ids are integers (old clients' row PKs) or strings (UUIDs, natural keys). The column keeps the
 * type: old clients validate acks against integer ids, so an integer must never come back as a string.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/libsql/migrator';

import { createDb, type Db } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { records } from '../../src/db/schema.js';
import { createRecordsStore } from '../../src/stores/records.js';

const MIGRATIONS = resolve(fileURLToPath(import.meta.url), '../../../drizzle');
const UUID = '019a5e2c-7c1d-7b3e-9f00-1a2b3c4d5e6f';

function tempUrl(): string {
  return `file:${join(mkdtempSync(join(tmpdir(), 'zyke-sync-ids-')), 'sync.db')}`;
}

async function freshDb(): Promise<Db> {
  const db = createDb(tempUrl());
  await runMigrations(db);
  return db;
}

function row(id: number | string, updatedAt: number, payload: Record<string, unknown> = {}) {
  return { id, updatedAt, payloadVersion: 1, payload, attachment: null };
}

/** SQLite's own storage class per id, so the test sees what is on disk rather than the driver's view. */
async function storageTypes(db: Db): Promise<Record<string, string>> {
  const rows = await db.all<{ id: number | string; t: string }>(
    sql`SELECT id, typeof(id) AS t FROM records ORDER BY collection, t`,
  );
  return Object.fromEntries(rows.map((r) => [String(r.id), r.t]));
}

test('integer and string ids live side by side and keep their type', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  const stored = await store.upsertBatch(
    'activities',
    [row(700, 1, { type: 'run' }), row(UUID, 1, { type: 'ride' })],
    Date.now(),
  );
  assert.deepEqual(
    [...stored].sort((a, b) => String(a).localeCompare(String(b))),
    [UUID, 700].sort((a, b) => String(a).localeCompare(String(b))),
  );
  assert.equal(typeof stored.find((id) => id !== UUID), 'number');

  const read = await db.select({ id: records.id }).from(records);
  assert.deepEqual(read.map((r) => typeof r.id).sort(), ['number', 'string']);
  assert.deepEqual(await storageTypes(db), { 700: 'integer', [UUID]: 'text' });
});

test('5 and "5" are different ids', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(5, 1, { v: 'int' }), row('5', 1, { v: 'str' })], 0);
  assert.equal((await db.select().from(records)).length, 2);

  assert.deepEqual(await store.deleteBatch('daily_metrics', ['5']), ['5']);
  const left = await db.select().from(records);
  assert.deepEqual(
    left.map((r) => [r.id, r.payload]),
    [[5, { v: 'int' }]],
  );
});

test('last-write-wins and deletes work on string ids', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('sleep_sessions', [row(UUID, 2000, { v: 'new' })], 0);
  assert.deepEqual(
    await store.upsertBatch('sleep_sessions', [row(UUID, 1000, { v: 'old' })], 0),
    [],
  );
  assert.deepEqual(
    await store.upsertBatch('sleep_sessions', [row(UUID, 3000, { v: 'newer' })], 0),
    [UUID],
  );
  const [stored] = await db.select().from(records);
  assert.deepEqual(stored!.payload, { v: 'newer' });

  assert.deepEqual(await store.deleteBatch('sleep_sessions', [UUID, 'missing']), [UUID]);
  assert.equal((await db.select().from(records)).length, 0);
});

test('migrating an integer-era database keeps its rows, their integer ids and the read indexes', async () => {
  // A migrations folder holding only 0000 + 0001: the schema every self-hosted server ran before this change.
  const oldFolder = mkdtempSync(join(tmpdir(), 'zyke-sync-old-migrations-'));
  cpSync(MIGRATIONS, oldFolder, { recursive: true });
  const journalPath = join(oldFolder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  journal.entries = journal.entries.filter((e) => e.tag < '0002');
  writeFileSync(journalPath, JSON.stringify(journal));

  const url = tempUrl();
  const old = createDb(url);
  await migrate(old, { migrationsFolder: oldFolder });
  await old.run(
    sql`INSERT INTO records (collection, id, updated_at, payload_version, payload, synced_at)
        VALUES ('heart_rate_minute', 400, 1, 7, '{"minuteStartUtc":60000}', 9),
               ('activities', 700, 5, 7, '{"startedAtUtc":1}', 9)`,
  );

  const db = createDb(url);
  await runMigrations(db);

  assert.deepEqual(await storageTypes(db), { 400: 'integer', 700: 'integer' });
  const read = await db.select({ id: records.id, syncedAt: records.syncedAt }).from(records);
  assert.deepEqual(read.map((r) => [r.id, r.syncedAt]).sort(), [
    [400, 9],
    [700, 9],
  ]);

  const indexes = await db.all<{ name: string }>(
    sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'records' AND sql IS NOT NULL ORDER BY name`,
  );
  assert.deepEqual(
    indexes.map((i) => i.name).filter((name) => !name.startsWith('records_api_')),
    ['records_activity_started_idx', 'records_change_seq_idx', 'records_hr_minute_idx'],
  );
  // The REST read indexes (DATA_API_INDEXES), one per typed collection, come with runMigrations.
  assert.ok(indexes.some((i) => i.name === 'records_api_daily_metrics_idx'));

  // The change feed migration numbers existing rows in arrival order (synced_at, then collection).
  const seqs = await db.select({ id: records.id, changeSeq: records.changeSeq }).from(records);
  assert.deepEqual(seqs.map((r) => [r.id, r.changeSeq]).sort(), [
    [400, 2],
    [700, 1],
  ]);

  // Old clients keep working on the migrated table: an integer upsert updates the integer row.
  const store = createRecordsStore(db);
  assert.deepEqual(await store.upsertBatch('activities', [row(700, 6)], 10), [700]);
  assert.deepEqual(await storageTypes(db), { 400: 'integer', 700: 'integer' });
});
