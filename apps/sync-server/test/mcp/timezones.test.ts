import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { userTimezones } from '../../src/db/schema.js';
import { createTimezoneResolver } from '../../src/mcp/timezones.js';

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-tz-'));
  const db = createDb(`file:${join(dir, 'tz.db')}`);
  await runMigrations(db);
  return db;
}

describe('createTimezoneResolver', () => {
  it('returns null when no rows exist', async () => {
    const db = await fixture();
    const tz = createTimezoneResolver(db);
    await tz.reload();
    assert.equal(tz.resolveAt(Date.UTC(2024, 0, 1)), null);
  });

  it('picks the most recent row whose effectiveFrom <= utcMs', async () => {
    const db = await fixture();
    await db.insert(userTimezones).values([
      {
        id: 1,
        timezone: 'Europe/Berlin',
        type: 'initial',
        utcOffsetMinutes: 60,
        effectiveFrom: Date.UTC(2024, 0, 1),
      },
      {
        id: 2,
        timezone: 'Europe/Berlin',
        type: 'dst_change',
        utcOffsetMinutes: 120,
        effectiveFrom: Date.UTC(2024, 2, 31, 1, 0, 0),
      },
      {
        id: 3,
        timezone: 'America/Los_Angeles',
        type: 'travel',
        utcOffsetMinutes: -420,
        effectiveFrom: Date.UTC(2024, 5, 1),
      },
    ]);
    const tz = createTimezoneResolver(db);
    await tz.reload();

    assert.equal(tz.resolveAt(Date.UTC(2024, 1, 15))?.utcOffsetMinutes, 60);
    assert.equal(tz.resolveAt(Date.UTC(2024, 3, 15))?.utcOffsetMinutes, 120);
    assert.equal(tz.resolveAt(Date.UTC(2024, 6, 15))?.utcOffsetMinutes, -420);
  });

  it('returns null for timestamps before any row', async () => {
    const db = await fixture();
    await db.insert(userTimezones).values({
      id: 1,
      timezone: 'Europe/Berlin',
      type: 'initial',
      utcOffsetMinutes: 60,
      effectiveFrom: Date.UTC(2024, 0, 1),
    });
    const tz = createTimezoneResolver(db);
    await tz.reload();
    assert.equal(tz.resolveAt(Date.UTC(2023, 0, 1)), null);
  });

  it('reload() picks up newly inserted rows', async () => {
    const db = await fixture();
    const tz = createTimezoneResolver(db);
    await tz.reload();
    assert.equal(tz.resolveAt(Date.UTC(2024, 0, 1)), null);

    await db.insert(userTimezones).values({
      id: 1,
      timezone: 'Europe/Berlin',
      type: 'initial',
      utcOffsetMinutes: 60,
      effectiveFrom: Date.UTC(2024, 0, 1),
    });
    await tz.reload();
    assert.equal(tz.resolveAt(Date.UTC(2024, 0, 2))?.timezone, 'Europe/Berlin');
  });

  it('handles non-finite input gracefully', async () => {
    const db = await fixture();
    const tz = createTimezoneResolver(db);
    await tz.reload();
    assert.equal(tz.resolveAt(NaN), null);
  });
});
