/**
 * Metric keys as API clients see them. The score is called Load: the new app
 * stores `load_*`, while the old app (and new-app rows synced before the
 * rename) carry `body_load_*`. Results always use the `load_*` name, and a
 * metric filter matches both spellings, so a client never has to know the old
 * one. Both spellings of one day are separate records and both are returned.
 */
const LEGACY_LOAD_PREFIX = 'body_load_';
const LOAD_PREFIX = 'load_';

/** The key under its current name (`body_load_score` → `load_score`); other keys unchanged. */
export function canonicalMetricKey(key: string): string {
  return key.startsWith(LEGACY_LOAD_PREFIX)
    ? LOAD_PREFIX + key.slice(LEGACY_LOAD_PREFIX.length)
    : key;
}

/** Every stored spelling of a key: the current name first, then the legacy one where it has one. */
export function metricKeyAliases(key: string): string[] {
  const canonical = canonicalMetricKey(key);
  return canonical.startsWith(LOAD_PREFIX)
    ? [canonical, LEGACY_LOAD_PREFIX + canonical.slice(LOAD_PREFIX.length)]
    : [canonical];
}

/** A row with its `metricKey` under the current name; the same object when nothing changes. */
export function withCanonicalMetricKey<T extends Record<string, unknown>>(row: T): T {
  const key = row.metricKey;
  if (typeof key !== 'string') return row;
  const canonical = canonicalMetricKey(key);
  return canonical === key ? row : { ...row, metricKey: canonical };
}

/** The collections whose rows carry a `metricKey`. */
export const METRIC_KEY_COLLECTIONS: ReadonlySet<string> = new Set([
  'daily_metrics',
  'weekly_metrics',
]);
