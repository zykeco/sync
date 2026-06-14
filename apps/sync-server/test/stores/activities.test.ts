import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { inArray } from 'drizzle-orm';

import { createDb, type Db } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { activities, activityHeartRate } from '../../src/db/schema.js';
import { createActivitiesStore } from '../../src/stores/activities.js';

async function freshDb(): Promise<Db> {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-store-'));
  const db = createDb(`file:${join(dir, 'sync.db')}`);
  await runMigrations(db);
  return db;
}

function activityRow(id: number) {
  return {
    id,
    source: 'auto_detected',
    startedAtUtc: 1_000 * id,
    endedAtUtc: 1_000 * id + 500,
    isDeleted: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

test('deleteBatch removes the activities and cascades their HR series', async () => {
  const db = await freshDb();
  const store = createActivitiesStore(db);

  await db.insert(activities).values([activityRow(1), activityRow(2)]);
  await db.insert(activityHeartRate).values([
    { id: 10, activityId: 1, offsetMs: 0, bpm: 100 },
    { id: 11, activityId: 1, offsetMs: 1_000, bpm: 101 },
    { id: 12, activityId: 2, offsetMs: 0, bpm: 99 },
  ]);

  const deleted = await store.deleteBatch([1]);
  assert.deepEqual(deleted, [1]);

  // Activity 1 is gone; activity 2 is untouched.
  const acts = await db.select().from(activities);
  assert.deepEqual(
    acts.map((a) => a.id),
    [2],
  );

  // Activity 1's HR series is cascaded away; activity 2's survives — so a
  // tombstone+reinsert replace no longer orphans the old remote samples.
  const hr = await db
    .select()
    .from(activityHeartRate)
    .where(inArray(activityHeartRate.activityId, [1, 2]));
  assert.deepEqual(
    hr.map((r) => r.id),
    [12],
  );
});

test('deleteBatch is a no-op for an empty id list', async () => {
  const db = await freshDb();
  const store = createActivitiesStore(db);

  await db.insert(activities).values([activityRow(1)]);
  await db.insert(activityHeartRate).values([{ id: 10, activityId: 1, offsetMs: 0, bpm: 100 }]);

  const deleted = await store.deleteBatch([]);
  assert.deepEqual(deleted, []);

  assert.equal((await db.select().from(activities)).length, 1);
  assert.equal((await db.select().from(activityHeartRate)).length, 1);
});
