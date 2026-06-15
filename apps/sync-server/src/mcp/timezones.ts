import { desc, eq, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { records } from '../db/schema.js';

export interface TimezoneRow {
  timezone: string;
  utcOffsetMinutes: number;
  effectiveFrom: number;
}

export interface TimezoneResolver {
  /** Returns the timezone active at the given UTC ms, or null if none. */
  resolveAt(utcMs: number): TimezoneRow | null;
  /** Force-reload from DB. Called between requests if needed. */
  reload(): Promise<void>;
}

/**
 * Cache the (small) user_timezones collection in memory, sorted by
 * effectiveFrom descending. The timezone fields live inside each record's JSON
 * payload, so they are read via json_extract.
 */
export function createTimezoneResolver(db: Db): TimezoneResolver {
  let cache: TimezoneRow[] = [];

  async function reload(): Promise<void> {
    const effectiveFrom = sql<number>`json_extract(${records.payload}, '$.effectiveFrom')`;
    const rows = await db
      .select({
        timezone: sql<string>`json_extract(${records.payload}, '$.timezone')`,
        utcOffsetMinutes: sql<number>`json_extract(${records.payload}, '$.utcOffsetMinutes')`,
        effectiveFrom,
      })
      .from(records)
      .where(eq(records.collection, 'user_timezones'))
      .orderBy(desc(effectiveFrom));
    cache = rows;
  }

  function resolveAt(utcMs: number): TimezoneRow | null {
    if (!Number.isFinite(utcMs)) return null;
    // cache is sorted descending by effectiveFrom; first row whose effectiveFrom <= utcMs wins.
    for (const row of cache) {
      if (row.effectiveFrom <= utcMs) return row;
    }
    return null;
  }

  return { resolveAt, reload };
}
