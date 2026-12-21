import {
  FULL_ACCESS,
  hasUserPreferences,
  type GroupAccess,
  type UserPreferences,
} from '@zykeco/sync-protocol';

import type { SqlClient } from '../sql.js';
import { readInContext, readSnapshot } from './context.js';
import { recordOf } from './records.js';
import { presentProfile } from './resources.js';

/**
 * The user profile in its typed shape, or null when none was synced. Fields of
 * groups `access` withholds (the Daily Log definitions without `logs`) are null.
 */
export async function readProfile(
  client: SqlClient,
  access: GroupAccess = FULL_ACCESS,
): Promise<Record<string, unknown> | null> {
  const { ctx } = await readSnapshot(client, [], { access });
  return ctx.profile ? presentProfile(recordOf(ctx.profile)) : null;
}

/**
 * The user's display preferences as `readUserPreferences` narrows them, all
 * null when none were synced. Never rejects for a missing or malformed profile,
 * and needs no change feed in the store.
 */
export async function loadUserPreferences(client: SqlClient): Promise<UserPreferences> {
  return (await readInContext(client, [])).ctx.prefs;
}

/**
 * The user's display preferences, normalized. `synced` is false while the app
 * has sent none; every field is then null and means "unknown", not a default.
 */
export async function readPreferences(client: SqlClient): Promise<Record<string, unknown>> {
  const { prefs } = (await readSnapshot(client, [])).ctx;
  return {
    units: prefs.units,
    weekStartsOn: prefs.weekStartsOn,
    scoreDisplayMode: prefs.scoreDisplayMode,
    language: prefs.language,
    regionLocale: prefs.regionLocale,
    pinnedMetrics: prefs.pinnedMetrics,
    synced: hasUserPreferences(prefs),
  };
}
