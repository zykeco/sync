/**
 * Scores on the app's scale for MCP clients.
 *
 * The servers store Ready, Load and the Load parts at ten times the value the app shows: the old app wrote
 * them from 0 to 100, and the new app's mirror multiplies its 0.0 to 10.0 values on upload (`toScore100`).
 * An AI client handed 71 says "Ready 71" where the app says 7.1, so the MCP tools divide before answering.
 * REST and webhooks serve the stored values unchanged; `query_collection` does too, because its filters
 * compare stored values in SQL.
 *
 * What is stored at ten times, as both apps write it (weekly metrics have no such contract and stay as stored):
 * - daily metrics `ready_score`, `load_score`, `load_target`, `load_cardio`, `load_movement`,
 *   `load_from_activities`, in either spelling (`body_load_*`), and their `_7d` / `_30d` / `_90d` baselines;
 * - the sleep-session field `sleepScore`;
 * - the activity fields `loadScore`, `cardioLoad`, `movementLoad`.
 *
 * Not converted: the daily `sleep_score` (only the new app writes it, already on its own scale; the old app
 * kept the Sleep score on the session), the other `load_*` metrics (a count, a ratio, a status, `*_alu`),
 * the `_calc_version` markers and every non-number value.
 */
import { canonicalMetricKey } from './metric-keys.js';

type Row = Record<string, unknown>;

export const TEN_TIMES_DAILY_METRICS: ReadonlySet<string> = new Set([
  'ready_score',
  'load_score',
  'load_target',
  'load_cardio',
  'load_movement',
  'load_from_activities',
]);

/** A baseline stored next to its metric: `<metric>_7d`, `_30d` or `_90d`. */
const BASELINE_SUFFIX = /_(?:7|30|90)d$/;

export const SLEEP_SESSION_TEN_TIMES_FIELDS: readonly string[] = ['sleepScore'];
export const ACTIVITY_TEN_TIMES_FIELDS: readonly string[] = [
  'loadScore',
  'cardioLoad',
  'movementLoad',
];

/** Whether a daily metric key is stored at ten times the app value. */
export function storedAtTenTimes(metricKey: string): boolean {
  const key = canonicalMetricKey(metricKey);
  return (
    TEN_TIMES_DAILY_METRICS.has(key) ||
    TEN_TIMES_DAILY_METRICS.has(key.replace(BASELINE_SUFFIX, ''))
  );
}

/**
 * A tenth of a stored value, without float noise and without rounding to one decimal: a baseline is an
 * average (72.35 → 7.235) and `load_from_activities` keeps two decimals, so the client rounds for display.
 */
export function toAppScale(stored: number): number {
  return Math.round(stored * 1e5) / 1e6;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A metric row with its `value` on the app scale when its key is stored at ten times. */
export function metricOnAppScale<T extends Row>(row: T): T {
  const key = row.metricKey;
  if (typeof key !== 'string' || !isFiniteNumber(row.value) || !storedAtTenTimes(key)) return row;
  return { ...row, value: toAppScale(row.value) };
}

/** A payload with the given number fields on the app scale; other fields as stored. */
export function fieldsOnAppScale<T extends Row>(row: T, fields: readonly string[]): T {
  let out: T | null = null;
  for (const field of fields) {
    const v = row[field];
    if (!isFiniteNumber(v)) continue;
    out ??= { ...row };
    (out as Row)[field] = toAppScale(v);
  }
  return out ?? row;
}
