import { Type, type Static } from '@sinclair/typebox';

/**
 * The weekly Assessment, narrowed for reading.
 *
 * The Assessment rates habits and fitness markers against reference values for
 * the user's age and sex on a scale from -5.0 to +5.0: 0 meets the reference,
 * positive is rated more favourably than the reference, negative less
 * favourably (for a `lower` metric such as resting heart rate that is a raw
 * value below the reference, for a `band` metric one inside the band). The app
 * computes it on the device every Monday
 * and mirrors two collections:
 *
 * - `assessment_snapshots`: one row per Monday, id = `weekStartIsoDate`. The
 *   score of the long window (up to 26 weeks), the scores of the last 4 weeks
 *   and of the weeks before them, the trend and the calibration flag.
 * - `assessment_metrics`: one row per metric and Monday, id =
 *   `<metricKey>:<weekStartIsoDate>` ({@link assessmentMetricRecordId}). Raw
 *   values and ratings per window, coverage, the measuring method and its
 *   confidence, the effective weight, and the reference anchors that were in
 *   force that week, so an old week reads against the reference it was rated
 *   with. Each row carries the `computedAtUtc` of its snapshot: the two
 *   collections sync separately, so a reader pairs a row with a snapshot only
 *   when the values match ({@link metricBelongsToSnapshot}).
 *
 * Scores and ratings are stored unrounded; one decimal is a presentation rule.
 *
 * **Read-side narrowing only, never a request validator.** Same reasoning as
 * `user-profile.ts` and `daily-log.ts`: every collection shares one route and
 * one open `payload` schema, so a newer app can add a field without 400-ing
 * against an older server. The readers below keep only what they understand and
 * answer `null` for a row that lacks its key fields.
 */

/** The band of the rounded score, which names the headline. */
export const ASSESSMENT_BANDS = [
  'well_ahead',
  'ahead',
  'on_track',
  'room_to_grow',
  'day_one',
] as const;
export type AssessmentBand = (typeof ASSESSMENT_BANDS)[number];

/** The trend of the last 4 weeks against the weeks before them. */
export const ASSESSMENT_TRENDS = ['improving', 'steady', 'declining'] as const;
export type AssessmentTrend = (typeof ASSESSMENT_TRENDS)[number];

/** The four domains a metric belongs to. */
export const ASSESSMENT_DOMAINS = ['sleep', 'activity', 'fitness', 'body'] as const;
export type AssessmentDomain = (typeof ASSESSMENT_DOMAINS)[number];

/** How a metric's raw value maps onto the scale. */
export const ASSESSMENT_DIRECTIONS = ['higher', 'lower', 'band'] as const;
export type AssessmentDirection = (typeof ASSESSMENT_DIRECTIONS)[number];

const NullableNumber = Type.Optional(Type.Union([Type.Number(), Type.Null()]));
const NullableString = Type.Optional(Type.Union([Type.String(), Type.Null()]));

/** The `assessment_snapshots` payload, as far as a server reads it. Open, like every payload. */
export const AssessmentSnapshotPayload = Type.Object(
  {
    /** The Monday (local date, `YYYY-MM-DD`) the snapshot belongs to; its windows end the Sunday before. */
    weekStartIsoDate: Type.Optional(Type.String()),
    /** When the device computed it (Unix ms). */
    computedAtUtc: NullableNumber,
    algoVersion: Type.Optional(Type.Union([Type.String(), Type.Number(), Type.Null()])),
    referenceVersion: Type.Optional(Type.Union([Type.String(), Type.Number(), Type.Null()])),
    /** Calendar days since the first day with data, at the snapshot. */
    daysOfData: NullableNumber,
    /** Days in the long window: whole weeks, 56 to 182. */
    longWindowDays: NullableNumber,
    ageYears: NullableNumber,
    sex: NullableString,
    /** -5.0 to +5.0, unrounded; null when too few domains had a rating. */
    score: NullableNumber,
    /** The same calculation over the last 28 days. */
    scoreShort: NullableNumber,
    /** The same calculation over the weeks before the last 28 days. */
    scorePrev: NullableNumber,
    band: NullableString,
    /** `improving` | `steady` | `declining`; null without enough wear time for a trend. */
    trendState: NullableString,
    /** True while the score is provisional (day 56 to 90). */
    calibrating: Type.Optional(Type.Union([Type.Boolean(), Type.Integer(), Type.Null()])),
    /** Which body measurements were rated: 1 body fat, 2 waist, 3 BMI, 4 none. */
    bodyTier: NullableNumber,
  },
  { additionalProperties: true },
);
export type AssessmentSnapshotPayload = Static<typeof AssessmentSnapshotPayload>;

const Anchors = Type.Object(
  {
    mLow: NullableNumber,
    zLow: NullableNumber,
    pLow: NullableNumber,
    pHigh: NullableNumber,
    zHigh: NullableNumber,
    mHigh: NullableNumber,
  },
  { additionalProperties: true },
);

/** The `assessment_metrics` payload, as far as a server reads it. Open, like every payload. */
export const AssessmentMetricPayload = Type.Object(
  {
    weekStartIsoDate: Type.Optional(Type.String()),
    metricKey: Type.Optional(Type.String()),
    /**
     * The `computedAtUtc` of the snapshot this row was computed with (Unix ms).
     * Snapshots and metrics sync as separate collections, so a recompute of a
     * week can land its snapshot before its metrics: a row belongs to a
     * snapshot only when the two values are equal.
     */
    computedAtUtc: NullableNumber,
    domain: NullableString,
    direction: NullableString,
    rawLong: NullableNumber,
    rawShort: NullableNumber,
    rawPrev: NullableNumber,
    ratingLong: NullableNumber,
    ratingShort: NullableNumber,
    ratingPrev: NullableNumber,
    /** Share of valid days in the window, 0 to 1. */
    coverageLong: NullableNumber,
    coverageShort: NullableNumber,
    /** How the value was measured, e.g. `estimate`, `field_test`, `lab`, `bioimpedance`. */
    method: NullableString,
    /** 1.0, 0.75 or 0.5: scales the weight, never the rating. */
    confidence: NullableNumber,
    /** The effective weight in the score after normalisation. */
    weight: NullableNumber,
    /**
     * The raw values at -5 (`mLow`), 0 (`zLow`) and +5 (`pLow`). A `band` metric
     * is +5 from `pLow` to `pHigh` and falls to 0 at `zHigh` and -5 at `mHigh`;
     * `higher` and `lower` metrics leave the high side null.
     */
    anchors: Type.Optional(Type.Union([Anchors, Type.Null()])),
    /** The citation of the reference values. */
    source: NullableString,
  },
  { additionalProperties: true },
);
export type AssessmentMetricPayload = Static<typeof AssessmentMetricPayload>;

export interface AssessmentSnapshotRead {
  weekStartIsoDate: string;
  computedAtUtc: number | null;
  algoVersion: string | null;
  referenceVersion: string | null;
  daysOfData: number | null;
  longWindowDays: number | null;
  ageYears: number | null;
  sex: string | null;
  score: number | null;
  scoreShort: number | null;
  scorePrev: number | null;
  /** One of {@link ASSESSMENT_BANDS} today; a later app may send another word, kept as sent. */
  band: string | null;
  /** One of {@link ASSESSMENT_TRENDS} today, or null without a trend. */
  trendState: string | null;
  calibrating: boolean | null;
  bodyTier: number | null;
}

export interface AssessmentAnchorsRead {
  mLow: number | null;
  zLow: number | null;
  pLow: number | null;
  pHigh: number | null;
  zHigh: number | null;
  mHigh: number | null;
}

export interface AssessmentMetricRead {
  weekStartIsoDate: string;
  metricKey: string;
  /** Equals the `computedAtUtc` of the snapshot it belongs to; see {@link metricBelongsToSnapshot}. */
  computedAtUtc: number | null;
  domain: string | null;
  direction: string | null;
  rawLong: number | null;
  rawShort: number | null;
  rawPrev: number | null;
  ratingLong: number | null;
  ratingShort: number | null;
  ratingPrev: number | null;
  coverageLong: number | null;
  coverageShort: number | null;
  method: string | null;
  confidence: number | null;
  weight: number | null;
  anchors: AssessmentAnchorsRead | null;
  source: string | null;
}

/** The record id of one metric row: `<metricKey>:<weekStartIsoDate>`. */
export function assessmentMetricRecordId(metricKey: string, weekStartIsoDate: string): string {
  return `${metricKey}:${weekStartIsoDate}`;
}

/**
 * Whether a metric row was computed together with a snapshot: same week and
 * the same `computedAtUtc`. A row with a missing or different value belongs to
 * another computation of that week (an update still in flight) and is not
 * shown with this snapshot.
 */
export function metricBelongsToSnapshot(
  metric: Pick<AssessmentMetricRead, 'weekStartIsoDate' | 'computedAtUtc'>,
  snapshot: Pick<AssessmentSnapshotRead, 'weekStartIsoDate' | 'computedAtUtc'>,
): boolean {
  return (
    metric.weekStartIsoDate === snapshot.weekStartIsoDate &&
    metric.computedAtUtc !== null &&
    metric.computedAtUtc === snapshot.computedAtUtc
  );
}

const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function pickNumber(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A version may arrive as a string or a number; it is presented as text. */
function pickVersion(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return pickString(source, key);
}

/** SQLite has no boolean, so a flag may arrive as 1/0 as well as true/false. */
function pickFlag(source: Record<string, unknown>, key: string): boolean | null {
  const value = source[key];
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  return null;
}

function pickWeek(source: Record<string, unknown>): string | null {
  const week = pickString(source, 'weekStartIsoDate');
  return week !== null && ISO_DATE_SHAPE.test(week) ? week : null;
}

/** One `assessment_snapshots` payload, narrowed; null when it has no valid `weekStartIsoDate`. */
export function readAssessmentSnapshot(payload: unknown): AssessmentSnapshotRead | null {
  if (!isPlainObject(payload)) return null;
  const weekStartIsoDate = pickWeek(payload);
  if (weekStartIsoDate === null) return null;
  return {
    weekStartIsoDate,
    computedAtUtc: pickNumber(payload, 'computedAtUtc'),
    algoVersion: pickVersion(payload, 'algoVersion'),
    referenceVersion: pickVersion(payload, 'referenceVersion'),
    daysOfData: pickNumber(payload, 'daysOfData'),
    longWindowDays: pickNumber(payload, 'longWindowDays'),
    ageYears: pickNumber(payload, 'ageYears'),
    sex: pickString(payload, 'sex'),
    score: pickNumber(payload, 'score'),
    scoreShort: pickNumber(payload, 'scoreShort'),
    scorePrev: pickNumber(payload, 'scorePrev'),
    band: pickString(payload, 'band'),
    trendState: pickString(payload, 'trendState'),
    calibrating: pickFlag(payload, 'calibrating'),
    bodyTier: pickNumber(payload, 'bodyTier'),
  };
}

/**
 * A metric row's `anchors` as an object, also when the app sent it as JSON
 * text; null for anything else (malformed text, a scalar, an array). The one
 * parser for the rule: the REST and MCP readers of `@zykeco/data-api` present
 * the object as sent through it, {@link readAssessmentMetric} narrows it further.
 */
export function parseAssessmentAnchors(value: unknown): Record<string, unknown> | null {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  return isPlainObject(parsed) ? parsed : null;
}

function readAnchors(value: unknown): AssessmentAnchorsRead | null {
  if (!isPlainObject(value)) return null;
  return {
    mLow: pickNumber(value, 'mLow'),
    zLow: pickNumber(value, 'zLow'),
    pLow: pickNumber(value, 'pLow'),
    pHigh: pickNumber(value, 'pHigh'),
    zHigh: pickNumber(value, 'zHigh'),
    mHigh: pickNumber(value, 'mHigh'),
  };
}

/**
 * One `assessment_metrics` payload, narrowed; null when it has no valid
 * `weekStartIsoDate` or no `metricKey`. `anchors` is also accepted as a JSON
 * string, for a row that passed through a text column first.
 */
export function readAssessmentMetric(payload: unknown): AssessmentMetricRead | null {
  if (!isPlainObject(payload)) return null;
  const weekStartIsoDate = pickWeek(payload);
  const metricKey = pickString(payload, 'metricKey');
  if (weekStartIsoDate === null || metricKey === null) return null;
  return {
    weekStartIsoDate,
    metricKey,
    computedAtUtc: pickNumber(payload, 'computedAtUtc'),
    domain: pickString(payload, 'domain'),
    direction: pickString(payload, 'direction'),
    rawLong: pickNumber(payload, 'rawLong'),
    rawShort: pickNumber(payload, 'rawShort'),
    rawPrev: pickNumber(payload, 'rawPrev'),
    ratingLong: pickNumber(payload, 'ratingLong'),
    ratingShort: pickNumber(payload, 'ratingShort'),
    ratingPrev: pickNumber(payload, 'ratingPrev'),
    coverageLong: pickNumber(payload, 'coverageLong'),
    coverageShort: pickNumber(payload, 'coverageShort'),
    method: pickString(payload, 'method'),
    confidence: pickNumber(payload, 'confidence'),
    weight: pickNumber(payload, 'weight'),
    anchors: readAnchors(parseAssessmentAnchors(payload.anchors)),
    source: pickString(payload, 'source'),
  };
}
