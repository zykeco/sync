import { inferValueType as inferSharedValueType } from '@zykeco/data-api';

export type MetricValueType =
  | 'seconds'
  | 'minutes'
  | 'milliseconds'
  | 'bpm'
  | 'percent'
  | 'ratio'
  | 'score'
  | 'score_0_10'
  | 'count'
  | 'kcal'
  | 'meters'
  | 'kilograms'
  | 'celsius'
  | 'unknown';

/**
 * Hand-curated overrides for metric keys whose name doesn't follow the suffix
 * convention. Add entries here as we learn about ambiguous keys. The suffix
 * inference below handles the common case.
 */
const OVERRIDES: Record<string, MetricValueType> = {
  steps: 'count',
  active_calories: 'kcal',
  total_calories: 'kcal',
  vo2_max: 'score',
  weight: 'kilograms',
  height: 'meters',
  sleep_efficiency: 'ratio',
};

interface SuffixRule {
  suffix: string;
  type: MetricValueType;
}

// Order matters — first match wins, so place longer/more specific suffixes first.
const SUFFIX_RULES: SuffixRule[] = [
  { suffix: '_ms', type: 'milliseconds' },
  { suffix: '_minutes', type: 'minutes' },
  { suffix: '_min', type: 'minutes' },
  { suffix: '_s', type: 'seconds' },
  { suffix: '_bpm', type: 'bpm' },
  { suffix: '_percent', type: 'percent' },
  { suffix: '_pct', type: 'percent' },
  { suffix: '_ratio', type: 'ratio' },
  { suffix: '_score', type: 'score' },
  { suffix: '_count', type: 'count' },
  { suffix: '_kcal', type: 'kcal' },
  { suffix: '_kg', type: 'kilograms' },
  { suffix: '_m', type: 'meters' },
  { suffix: '_c', type: 'celsius' },
];

export function inferValueType(metricKey: string): MetricValueType {
  const override = OVERRIDES[metricKey];
  if (override) return override;
  // The composite scores, the Load parts and their baselines (0.0 to 10.0) follow the shared rule.
  if (inferSharedValueType(metricKey) === 'score_0_10') return 'score_0_10';
  for (const rule of SUFFIX_RULES) {
    if (metricKey.endsWith(rule.suffix)) return rule.type;
  }
  return 'unknown';
}
