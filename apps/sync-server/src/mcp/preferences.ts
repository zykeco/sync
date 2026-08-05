import {
  type UserPreferences,
  EMPTY_USER_PREFERENCES,
  readUserPreferences,
} from '@zykeco/sync-protocol';
import { eq } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { records } from '../db/schema.js';

export interface PreferencesResolver {
  /**
   * Read the user's preferences from the singleton `user_profile` record.
   *
   * Deliberately **not** cached: unlike `createTimezoneResolver`, whose owner
   * calls `reload()` inside each handler, this resolver is created once in
   * `mcpRoutes()` and lives for the whole process — a cache here would load at
   * boot and never see a preference change again. One indexed row read per
   * `tools/call` is cheap next to `tz.reload()`, which selects the entire
   * `user_timezones` collection on four of the tools.
   *
   * Never rejects: a missing record, a legacy payload or a malformed one all
   * come back as {@link EMPTY_USER_PREFERENCES}, which renders as silence
   * rather than as invented defaults.
   */
  load(): Promise<UserPreferences>;
}

export function createPreferencesResolver(db: Db): PreferencesResolver {
  return {
    async load(): Promise<UserPreferences> {
      const rows = await db
        .select({ payload: records.payload })
        .from(records)
        .where(eq(records.collection, 'user_profile'))
        .limit(1);
      const row = rows[0];
      return row ? readUserPreferences(row.payload) : EMPTY_USER_PREFERENCES;
    },
  };
}
