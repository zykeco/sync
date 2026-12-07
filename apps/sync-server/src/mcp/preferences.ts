import { loadUserPreferences } from '@zykeco/data-api';
import type { UserPreferences } from '@zykeco/sync-protocol';

import type { Db } from '../db/client.js';

export interface PreferencesResolver {
  /**
   * Read the user's preferences from the singleton `user_profile` record.
   *
   * Deliberately **not** cached: this resolver is created once in
   * `mcpRoutes()` and lives for the whole process, so a cache here would load
   * at boot and never see a preference change again. One indexed row read per
   * `tools/call` is cheap.
   *
   * Never rejects: a missing record, a legacy payload or a malformed one all
   * come back as `EMPTY_USER_PREFERENCES`, which renders as silence rather
   * than as invented defaults.
   */
  load(): Promise<UserPreferences>;
}

/** Reads through the read layer of `@zykeco/data-api`, as the tools do. */
export function createPreferencesResolver(db: Db): PreferencesResolver {
  return { load: () => loadUserPreferences(db.$client) };
}
