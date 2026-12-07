import {
  createTimezoneResolver as createZoneHistory,
  TIMEZONES_STATEMENT,
  type TimezoneRow,
} from '@zykeco/data-api';

import type { Db } from '../db/client.js';

export type { TimezoneRow };

export interface TimezoneResolver {
  /** Returns the timezone active at the given UTC ms, or null if none. */
  resolveAt(utcMs: number): TimezoneRow | null;
  /** Force-reload from DB. Called between requests if needed. */
  reload(): Promise<void>;
}

/**
 * The user_timezones collection in memory, read through the read layer of
 * `@zykeco/data-api`. This server's rule: an instant before the first row has
 * no zone (the read layer, like Zyke Cloud, answers with the oldest row).
 */
export function createTimezoneResolver(db: Db): TimezoneResolver {
  let history = createZoneHistory([]);

  async function reload(): Promise<void> {
    const [result] = await db.$client.batch([TIMEZONES_STATEMENT], 'read');
    history = createZoneHistory(result ? Array.from(result.rows) : []);
  }

  function resolveAt(utcMs: number): TimezoneRow | null {
    const row = history.resolveAt(utcMs);
    return row && row.effectiveFrom <= utcMs ? row : null;
  }

  return { resolveAt, reload };
}
