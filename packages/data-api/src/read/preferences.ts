import {
  EMPTY_USER_PREFERENCES,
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
 * Whether the user hides the Ready Score, evaluated inside the query that reads
 * the rows it filters, so the decision and the rows always come from one
 * snapshot. Reads the same record as {@link PROFILE_STATEMENT} and matches
 * `hidesReadyScore(readUserPreferences(payload))`: only the exact value `hide`.
 */
export const HIDES_READY_SCORE_SQL =
  "coalesce((SELECT json_extract(p.payload, '$.scoreDisplayMode') = 'hide' FROM records AS p " +
  "WHERE p.collection = 'user_profile' ORDER BY p.id LIMIT 1), 0)";

/**
 * The SQL condition that keeps the Ready Score family (`ready_score`,
 * `ready_score_7d`, … see `isReadyScoreMetricKey`) out of a read while the
 * user hides that score, so pages and cursors stay honest. Case-sensitive on
 * purpose (GLOB, not LIKE): only the app's exact keys are the score.
 */
export function hiddenScoreFilter(metricKeyExpr: string): string {
  return (
    `NOT (${HIDES_READY_SCORE_SQL} AND coalesce(${metricKeyExpr} = 'ready_score' ` +
    `OR ${metricKeyExpr} GLOB 'ready_score_*', 0))`
  );
}

/**
 * The same rule over record ids, for deletions in the change feed: a deleted
 * metric record carries no payload, but its id (`ready_score_7d:2026-12-01`)
 * names the key.
 *
 * Integer ids (rows of the deprecated old app) name nothing and are emitted:
 * such an id is an opaque row number, and a consumer never saw the record it
 * deleted while the score was hidden (cursors expire when the visibility
 * changes), so the deletion carries no key and no value. What does show is
 * that some row the reader never received was deleted. Withholding them would
 * instead leave deleted non-score rows behind in every consumer, as a
 * tombstone cannot tell a score row from any other.
 */
export function hiddenScoreIdFilter(idExpr = 'id'): string {
  return (
    `NOT (${HIDES_READY_SCORE_SQL} AND collection IN ('daily_metrics', 'weekly_metrics') ` +
    `AND typeof(${idExpr}) = 'text' AND (${idExpr} GLOB 'ready_score:*' OR ${idExpr} GLOB 'ready_score_*'))`
  );
}
