import { canonicalMetricKey } from './metric-keys.js';

/**
 * How to read a metric's raw number, inferred from its key. Part of the stable API.
 *
 * `score_0_10` marks the composite scores (Ready, Sleep, Load), the Load parts and their baselines: a decimal
 * from 0.0 to 10.0 that the app shows with one decimal, never an integer and never out of 100. Any other
 * `*_score` key stays a plain `score`.
 */
export const METRIC_VALUE_TYPES = [
  'seconds',
  'minutes',
  'milliseconds',
  'bpm',
  'percent',
  'ratio',
  'score',
  'score_0_10',
  'count',
  'kcal',
  'meters',
  'kilograms',
  'celsius',
  'ml/kg/min',
  'unknown',
] as const;
export type MetricValueType = (typeof METRIC_VALUE_TYPES)[number];

/** Keys whose name does not follow the suffix convention. */
const OVERRIDES: Record<string, MetricValueType> = {
  steps: 'count',
  active_calories: 'kcal',
  total_calories: 'kcal',
  vo2_max: 'ml/kg/min',
  vo2max: 'ml/kg/min',
  weight: 'kilograms',
  height: 'meters',
  sleep_efficiency: 'ratio',
};

/** The composite scores and the Load parts, all on the 0.0 to 10.0 scale (canonical `load_*` spelling). */
const SCORE_0_10_METRICS: ReadonlySet<string> = new Set([
  'ready_score',
  'sleep_score',
  'load_score',
  'load_target',
  'load_cardio',
  'load_movement',
  'load_from_activities',
]);

/** A baseline the app syncs next to its metric: `<metric>_7d`, `_30d` or `_90d`. */
const BASELINE_SUFFIX = /_(?:7|30|90)d$/;

function isScore0to10(metricKey: string): boolean {
  const key = canonicalMetricKey(metricKey);
  return SCORE_0_10_METRICS.has(key) || SCORE_0_10_METRICS.has(key.replace(BASELINE_SUFFIX, ''));
}

// First match wins, so longer and more specific suffixes come first.
const SUFFIX_RULES: readonly (readonly [suffix: string, type: MetricValueType])[] = [
  ['_ms', 'milliseconds'],
  ['_minutes', 'minutes'],
  ['_min', 'minutes'],
  ['_s', 'seconds'],
  ['_bpm', 'bpm'],
  ['_percent', 'percent'],
  ['_pct', 'percent'],
  ['_ratio', 'ratio'],
  ['_score', 'score'],
  ['_count', 'count'],
  ['_kcal', 'kcal'],
  ['_kg', 'kilograms'],
  ['_m', 'meters'],
  ['_c', 'celsius'],
];

export function inferValueType(metricKey: string): MetricValueType {
  const override = Object.hasOwn(OVERRIDES, metricKey) ? OVERRIDES[metricKey] : undefined;
  if (override) return override;
  if (isScore0to10(metricKey)) return 'score_0_10';
  for (const [suffix, type] of SUFFIX_RULES) {
    if (metricKey.endsWith(suffix)) return type;
  }
  return 'unknown';
}
