import { hasUserPreferences } from '@zykeco/sync-protocol';

import type { SqlClient } from '../sql.js';
import { readSnapshot } from './context.js';
import { recordOf } from './records.js';
import { presentProfile } from './resources.js';

/** The user profile in its typed shape, or null when none was synced. */
export async function readProfile(client: SqlClient): Promise<Record<string, unknown> | null> {
  const { ctx } = await readSnapshot(client, []);
  return ctx.profile ? presentProfile(recordOf(ctx.profile)) : null;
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
