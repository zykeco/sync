/**
 * The set of known sync collections. The generic sync route validates the
 * `:collection` path segment against this list so typos don't silently create
 * junk collections. Adding a new entity type to the system means adding its
 * name here — no new table, store, or route.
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
  'log_entries',
] as const;

export type Collection = (typeof COLLECTIONS)[number];

const COLLECTION_SET = new Set<string>(COLLECTIONS);

export function isCollection(value: string): value is Collection {
  return COLLECTION_SET.has(value);
}
