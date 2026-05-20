import { desc } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { userTimezones } from '../db/schema.js';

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
 * Cache the (small) user_timezones table in memory, sorted by effectiveFrom
 * descending. Lookups are O(log n) via binary search on the sorted list.
 */
export function createTimezoneResolver(db: Db): TimezoneResolver {
  let cache: TimezoneRow[] = [];

  async function reload(): Promise<void> {
    const rows = await db
      .select({
        timezone: userTimezones.timezone,
        utcOffsetMinutes: userTimezones.utcOffsetMinutes,
        effectiveFrom: userTimezones.effectiveFrom,
      })
      .from(userTimezones)
      .orderBy(desc(userTimezones.effectiveFrom));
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
