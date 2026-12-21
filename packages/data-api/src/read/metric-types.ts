/** How to read a metric's raw number, inferred from its key. Part of the stable API. */
export const METRIC_VALUE_TYPES = [
  'seconds',
  'minutes',
  'milliseconds',
  'bpm',
  'percent',
  'ratio',
  'score',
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
export const METRIC_VALUE_TYPE_OVERRIDES: Readonly<Record<string, MetricValueType>> = {
  steps: 'count',
  active_calories: 'kcal',
  total_calories: 'kcal',
  vo2_max: 'ml/kg/min',
  vo2max: 'ml/kg/min',
  weight: 'kilograms',
  height: 'meters',
  sleep_efficiency: 'ratio',
  // Percent, although the names say nothing about it and `_min` reads as minutes.
  spo2: 'percent',
  spo2_low: 'percent',
  spo2_day_avg: 'percent',
  spo2_day_min: 'percent',
  spo2_day_max: 'percent',
};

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
  const override = Object.hasOwn(METRIC_VALUE_TYPE_OVERRIDES, metricKey)
    ? METRIC_VALUE_TYPE_OVERRIDES[metricKey]
    : undefined;
  if (override) return override;
  for (const [suffix, type] of SUFFIX_RULES) {
    if (metricKey.endsWith(suffix)) return type;
  }
  return 'unknown';
}
