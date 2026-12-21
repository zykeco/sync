/**
 * The known sync collections, shared by every server that speaks this protocol
 * (the self-hosted `@zykeco/sync-server` and the hosted Zyke Cloud backend).
 * A server validates the `:collection` path segment against this list, so a
 * typo never creates a junk collection. Adding an entity type means adding its
 * name here: no new table, store or route.
 *
 * Clients skip a collection a server answers 404 for, so an older server
 * missing a name never breaks a newer client; it only never receives that
 * collection. Keeping one list here is what keeps the servers in step.
 */
export const COLLECTIONS = [
  'daily_metrics',
  'weekly_metrics',
  'sleep_sessions',
  'user_timezones',
  'user_profile',
  'daily_stress_burden',
  'heart_rate_minute',
  'hr_zone_history',
  'activities',
  'instant_metrics',
  'spo2_readings',
  'log_entries',
  'log_types',
  'body_state_events',
  'vo2max_calibrations',
  'assessment_snapshots',
  'assessment_metrics',
] as const;

export type Collection = (typeof COLLECTIONS)[number];

const COLLECTION_SET: ReadonlySet<string> = new Set(COLLECTIONS);

export function isCollection(value: string): value is Collection {
  return COLLECTION_SET.has(value);
}
