import {
  EMPTY_USER_PREFERENCES,
  hidesReadyScore,
  readUserPreferences,
  type UserPreferences,
} from '@zykeco/sync-protocol';

import { parseJsonColumn, type SqlRow, type SqlStatement } from '../sql.js';

/** The singleton profile record (preferences and Daily Log definitions live on it). */
export const PROFILE_STATEMENT: SqlStatement = {
  sql: "SELECT id, updated_at, payload_version, payload FROM records WHERE collection = 'user_profile' ORDER BY id LIMIT 1",
  args: [],
};

export function preferencesOf(profileRow: SqlRow | undefined): UserPreferences {
  return profileRow
    ? readUserPreferences(parseJsonColumn(profileRow.payload))
    : EMPTY_USER_PREFERENCES;
}

/**
 * The SQL condition that keeps the Ready Score family (`ready_score`,
 * `ready_score_7d`, … see `isReadyScoreMetricKey`) out of a read when the user
 * hides that score, so pages and cursors stay honest. `null` when nothing is
 * hidden. Case-sensitive on purpose (GLOB, not LIKE): only the app's exact keys
 * are the score.
 */
export function hiddenScoreFilter(prefs: UserPreferences, metricKeyExpr: string): string | null {
  if (!hidesReadyScore(prefs)) return null;
  return `NOT coalesce(${metricKeyExpr} = 'ready_score' OR ${metricKeyExpr} GLOB 'ready_score_*', 0)`;
}

/**
 * The same rule over record ids, for deletions in the change feed: a deleted
 * metric record carries no payload, but its id (`ready_score_7d:2026-12-01`)
 * names the key. Integer ids (old app rows) cannot be told apart and pass.
 */
export function hiddenScoreIdFilter(prefs: UserPreferences, idExpr = 'id'): string | null {
  if (!hidesReadyScore(prefs)) return null;
  return (
    `NOT (collection IN ('daily_metrics', 'weekly_metrics') AND typeof(${idExpr}) = 'text' ` +
    `AND (${idExpr} GLOB 'ready_score:*' OR ${idExpr} GLOB 'ready_score_*'))`
  );
}
