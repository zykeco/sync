import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { and, eq } from 'drizzle-orm';

import { createDb, type Db } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { records } from '../../src/db/schema.js';
import { createRecordsStore } from '../../src/stores/records.js';

async function freshDb(): Promise<Db> {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-records-'));
  const db = createDb(`file:${join(dir, 'sync.db')}`);
  await runMigrations(db);
  return db;
}

function row(id: number, updatedAt: number, payload: Record<string, unknown> = {}) {
  return { id, updatedAt, payloadVersion: 1, payload, attachment: null };
}

test('upsertBatch inserts new rows and returns their ids', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  const stored = await store.upsertBatch(
    'daily_metrics',
    [row(1, 10, { metricKey: 'rhr', value: 58 }), row(2, 10, { metricKey: 'steps', value: 100 })],
    Date.now(),
  );
  assert.deepEqual(stored.sort(), [1, 2]);

  const all = await db.select().from(records).where(eq(records.collection, 'daily_metrics'));
  assert.equal(all.length, 2);
});

test('upsertBatch is last-write-wins and only returns ids actually written', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(1, 2000, { value: 'new' })], Date.now());
  // Stale write (older updatedAt) is skipped by the LWW guard...
  const staleStored = await store.upsertBatch(
    'daily_metrics',
    [row(1, 1000, { value: 'stale' })],
    Date.now(),
  );
  // ...so it is NOT reported as stored.
  assert.deepEqual(staleStored, []);

  const [stored] = await db
    .select()
    .from(records)
    .where(and(eq(records.collection, 'daily_metrics'), eq(records.id, 1)));
  assert.equal(stored!.updatedAt, 2000);
  assert.deepEqual(stored!.payload, { value: 'new' });
});

test('upsertBatch persists an attachment alongside the payload', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch(
    'activities',
    [
      {
        id: 700,
        updatedAt: 5,
        payloadVersion: 1,
        payload: { type: 'run' },
        attachment: { heartRate: [120, 130] },
      },
    ],
    Date.now(),
  );

  const [stored] = await db.select().from(records).where(eq(records.collection, 'activities'));
  assert.deepEqual(stored!.attachment, { heartRate: [120, 130] });
});

test('deleteBatch only removes ids within the given collection', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  // Same id `1` exists in two collections — delete must be scoped.
  await store.upsertBatch('daily_metrics', [row(1, 1)], Date.now());
  await store.upsertBatch('weekly_metrics', [row(1, 1)], Date.now());

  const deleted = await store.deleteBatch('daily_metrics', [1]);
  assert.deepEqual(deleted, [1]);

  assert.equal(
    (await db.select().from(records).where(eq(records.collection, 'daily_metrics'))).length,
    0,
  );
  assert.equal(
    (await db.select().from(records).where(eq(records.collection, 'weekly_metrics'))).length,
    1,
  );
});

test('deleteBatch is a no-op for an empty id list', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(1, 1)], Date.now());
  const deleted = await store.deleteBatch('daily_metrics', []);
  assert.deepEqual(deleted, []);
  assert.equal((await db.select().from(records)).length, 1);
});

test('deleteBatch only returns ids that actually existed', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(1, 1)], Date.now());
  // id 1 exists, id 999 does not — only 1 comes back.
  const deleted = await store.deleteBatch('daily_metrics', [1, 999]);
  assert.deepEqual(deleted, [1]);
});

test('wipeAll clears every collection', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(1, 1), row(2, 1)], Date.now());
  await store.upsertBatch('activities', [row(3, 1)], Date.now());

  const wipedAll = await store.wipeAll();
  assert.equal(wipedAll, 3);
  assert.equal((await db.select().from(records)).length, 0);
});

test('an in-memory store keeps working after wipeAll', async () => {
  // libsql detaches a local connection for an interactive transaction; an
  // in-memory store then continued on a fresh empty database ("no such table").
  const db = createDb('file::memory:');
  await runMigrations(db);
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(1, 1), row(2, 1)], Date.now());
  assert.equal(await store.wipeAll(), 2);

  assert.deepEqual(await store.upsertBatch('daily_metrics', [row(3, 1)], Date.now()), [3]);
  assert.equal((await db.select().from(records)).length, 1);
  db.$client.close();
});

test('upsertBatch stamps synced_at with the server-received time', async () => {
  const db = await freshDb();
  const store = createRecordsStore(db);

  await store.upsertBatch('daily_metrics', [row(1, 1000)], 5_000);
  let [stored] = await db
    .select()
    .from(records)
    .where(and(eq(records.collection, 'daily_metrics'), eq(records.id, 1)));
  assert.equal(stored!.syncedAt, 5_000);

  // An accepted update re-stamps synced_at with the newer server time.
  await store.upsertBatch('daily_metrics', [row(1, 2000)], 6_000);
  [stored] = await db
    .select()
    .from(records)
    .where(and(eq(records.collection, 'daily_metrics'), eq(records.id, 1)));
  assert.equal(stored!.syncedAt, 6_000);

  // A stale write the LWW guard skips must NOT bump synced_at — otherwise a
  // no-op would look like fresh data to a future pull cursor.
  await store.upsertBatch('daily_metrics', [row(1, 1500)], 7_000);
  [stored] = await db
    .select()
    .from(records)
    .where(and(eq(records.collection, 'daily_metrics'), eq(records.id, 1)));
  assert.equal(stored!.syncedAt, 6_000);
});
