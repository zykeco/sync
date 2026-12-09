import { Type, type Static } from '@sinclair/typebox';

import { joinOr } from '../text.js';
import { ASSESSMENT_BANDS } from './assessment.js';

/**
 * The one payload shape this package types.
 *
 * Every other collection travels as an opaque `payload` inside a
 * {@link RecordEnvelope} — the domain shape belongs to the mobile app and no
 * server ever looks inside. `user_profile` is the exception: it carries the
 * user's *display preferences* (units, language, which composite scores they
 * opted out of seeing), and a server has to interpret those to tell an MCP
 * client how to present the data. Typing it here is what keeps the self-hosted
 * server and the hosted one from drifting in what they say.
 *
 * **Read-side narrowing only — never wire this into a request validator.** Both
 * servers route every collection through one handler with one schema
 * (`RecordsBatchWrite`), whose `payload` is an open object on purpose, so a
 * newer mobile build can add a field without 400-ing against an older server.
 * There is no seam for a per-collection payload schema, and adding one would
 * break forward compatibility.
 *
 * **Absent means unknown, not default.** Mobile ships over weeks, so a server
 * will spend a long time reading profiles written before preferences existed.
 * Every field below therefore narrows to `null` when missing, and
 * {@link renderPreferenceInstructions} omits the line entirely — telling an
 * agent "metric" about a user who is on imperial is worse than saying nothing.
 */

/** Measurement system behind weight, height and distance. */
export const MEASUREMENT_SYSTEMS = ['metric', 'imperial'] as const;
export type MeasurementSystem = (typeof MEASUREMENT_SYSTEMS)[number];

/**
 * Food-energy unit. `cal` and `kcal` are the same magnitude — dietary
 * "Calories" are kilocalories — and differ only in the suffix. `kj` converts.
 */
export const ENERGY_UNITS = ['cal', 'kcal', 'kj'] as const;
export type EnergyUnit = (typeof ENERGY_UNITS)[number];

/** Duration reading: `1h 20m` (unit) vs `01:20` (clock). */
export const DURATION_FORMATS = ['unit', 'clock'] as const;
export type DurationFormat = (typeof DURATION_FORMATS)[number];

/** Time-of-day reading. Distinct from {@link DURATION_FORMATS} — a duration has no am/pm. */
export const CLOCK_FORMATS = ['12h', '24h'] as const;
export type ClockFormat = (typeof CLOCK_FORMATS)[number];

export const WEEK_STARTS = ['monday', 'sunday'] as const;
export type WeekStart = (typeof WEEK_STARTS)[number];

/**
 * How the composite scores (Ready, Sleep, Load) may be presented.
 *
 * - `numbers` — the raw 0..100 value. The app default, and the historical behaviour.
 * - `wording` — the band word instead of the number, for all three scores.
 * - `hide`    — the user opted out of the Ready Score entirely. Sleep and Load
 *               stay visible and fall back to `wording`.
 *
 * Mirrors `SCORE_DISPLAY_MODES` in the mobile app (`@/lib/metrics/score-display`).
 */
export const SCORE_DISPLAY_MODES = ['numbers', 'wording', 'hide'] as const;
export type ScoreDisplayMode = (typeof SCORE_DISPLAY_MODES)[number];

/** A stored unit choice: an explicit value, or `'default'` → derived from the device locale. */
const DEFAULT_LITERAL = 'default';

const Enum = <T extends readonly string[]>(values: T) =>
  Type.Optional(Type.Union(values.map((v) => Type.Literal(v))));

const EnumOrDefault = <T extends readonly string[]>(values: T) =>
  Type.Optional(Type.Union([...values, DEFAULT_LITERAL].map((v) => Type.Literal(v))));

/**
 * The preference-bearing subset of the `user_profile` payload. Deliberately
 * partial: the payload also carries the profile proper (name, birth date, HR
 * zones, …), which no server interprets, and `additionalProperties` keeps those
 * — and any future field — flowing through untouched.
 */
export const UserProfilePayload = Type.Object(
  {
    // The user's literal choice. `'default'` means "derive from the device
    // locale", which only the device can do — hence the resolved pair below.
    // Carried for a future restore path; a server should read `units*`.
    prefMeasurement: EnumOrDefault(MEASUREMENT_SYSTEMS),
    prefEnergy: EnumOrDefault(ENERGY_UNITS),
    prefDuration: EnumOrDefault(DURATION_FORMATS),
    prefClock: EnumOrDefault(CLOCK_FORMATS),
    // The same four with `'default'` already collapsed by the writing device,
    // using its locale at write time. A snapshot: a reader must not attempt to
    // re-resolve `'default'` itself — it has no access to that device.
    unitsMeasurement: Enum(MEASUREMENT_SYSTEMS),
    unitsEnergy: Enum(ENERGY_UNITS),
    unitsDuration: Enum(DURATION_FORMATS),
    unitsClock: Enum(CLOCK_FORMATS),
    weekStartsOn: Enum(WEEK_STARTS),
    scoreDisplayMode: Enum(SCORE_DISPLAY_MODES),
    /** App language as a bare BCP-47 subtag, e.g. `de`. */
    language: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    /** The device's full BCP-47 tag including region, e.g. `en-GB`. */
    regionLocale: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    /** JSON-encoded ordered list of pinned metric ids — a *string* on the wire. */
    pinnedMetrics: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    // The Daily Log's configuration rides the profile because it is
    // configuration, not data — read both with `readLogDefinitions` in
    // `./daily-log.js`, which owns their parsing and narrowing.
    /** JSON-encoded array of the Daily Log definitions the user authored — a *string* on the wire. */
    customLogDefinitions: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    /** JSON-encoded ordered list of favourited definition ids — a *string* on the wire. */
    favoriteLogDefinitions: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  },
  { additionalProperties: true },
);
export type UserProfilePayload = Static<typeof UserProfilePayload>;

/** Resolved unit choices. `null` = never synced; present nothing rather than guess. */
export interface ResolvedUnits {
  measurement: MeasurementSystem | null;
  energy: EnergyUnit | null;
  duration: DurationFormat | null;
  clock: ClockFormat | null;
}

/** The user's literal choices, `'default'` preserved. Only useful for restoring settings. */
export interface RawUnitPreferences {
  measurement: MeasurementSystem | 'default' | null;
  energy: EnergyUnit | 'default' | null;
  duration: DurationFormat | 'default' | null;
  clock: ClockFormat | 'default' | null;
}

export interface UserPreferences {
  units: ResolvedUnits;
  rawUnits: RawUnitPreferences;
  weekStartsOn: WeekStart | null;
  scoreDisplayMode: ScoreDisplayMode | null;
  language: string | null;
  regionLocale: string | null;
  /** Parsed from the payload's JSON string. `null` when unset or unparseable. */
  pinnedMetrics: string[] | null;
}

/** What a profile that predates preference sync — or no profile at all — narrows to. */
export const EMPTY_USER_PREFERENCES: UserPreferences = {
  units: { measurement: null, energy: null, duration: null, clock: null },
  rawUnits: { measurement: null, energy: null, duration: null, clock: null },
  weekStartsOn: null,
  scoreDisplayMode: null,
  language: null,
  regionLocale: null,
  pinnedMetrics: null,
};

function pick<T extends string>(
  source: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T | null {
  const value = source[key];
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

function pickString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * `pinned_metrics` is a JSON-encoded string column, so it arrives as a string
 * rather than an array. Parse it here — defensively, since the payload is
 * untrusted — so consumers get the list rather than a blob to re-parse.
 */
function parsePinnedMetrics(value: unknown): string[] | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((entry): entry is string => typeof entry === 'string');
  } catch {
    return null;
  }
}

/**
 * Narrow an opaque `user_profile` payload into preferences.
 *
 * Never throws and never rejects: an unknown enum value, a missing field, a
 * legacy payload or a non-object all narrow to `null` field by field. That is
 * the whole point — a server must keep answering when a client is newer, older,
 * or wrong, and it must not invent a preference the user never expressed.
 */
export function readUserPreferences(payload: unknown): UserPreferences {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return EMPTY_USER_PREFERENCES;
  }
  const p = payload as Record<string, unknown>;

  return {
    units: {
      measurement: pick(p, 'unitsMeasurement', MEASUREMENT_SYSTEMS),
      energy: pick(p, 'unitsEnergy', ENERGY_UNITS),
      duration: pick(p, 'unitsDuration', DURATION_FORMATS),
      clock: pick(p, 'unitsClock', CLOCK_FORMATS),
    },
    rawUnits: {
      measurement: pick(p, 'prefMeasurement', [...MEASUREMENT_SYSTEMS, DEFAULT_LITERAL]),
      energy: pick(p, 'prefEnergy', [...ENERGY_UNITS, DEFAULT_LITERAL]),
      duration: pick(p, 'prefDuration', [...DURATION_FORMATS, DEFAULT_LITERAL]),
      clock: pick(p, 'prefClock', [...CLOCK_FORMATS, DEFAULT_LITERAL]),
    },
    weekStartsOn: pick(p, 'weekStartsOn', WEEK_STARTS),
    scoreDisplayMode: pick(p, 'scoreDisplayMode', SCORE_DISPLAY_MODES),
    language: pickString(p, 'language'),
    regionLocale: pickString(p, 'regionLocale'),
    pinnedMetrics: parsePinnedMetrics(p.pinnedMetrics),
  };
}

/**
 * Whether anything at all was synced. `pinnedMetrics` is excluded — it predates
 * this feature, so an old profile carrying only pins is still "no preferences".
 */
export function hasUserPreferences(prefs: UserPreferences): boolean {
  return (
    prefs.units.measurement !== null ||
    prefs.units.energy !== null ||
    prefs.units.duration !== null ||
    prefs.units.clock !== null ||
    prefs.weekStartsOn !== null ||
    prefs.scoreDisplayMode !== null ||
    prefs.language !== null
  );
}

/**
 * Whether the Ready Score must be withheld entirely.
 *
 * Exported so both servers filter identically rather than each re-deriving the
 * rule. `hide` is the only mode that suppresses data — under `wording` the score
 * is still shown, just as a band word, and a consumer needs the number to name
 * the band. Mirrors `isReadyHidden` in the mobile app.
 */
export function hidesReadyScore(prefs: UserPreferences): boolean {
  return prefs.scoreDisplayMode === 'hide';
}

/** The `daily_metrics` key carrying the Ready Score. */
export const READY_SCORE_METRIC_KEY = 'ready_score';

/**
 * Whether a metric key carries the Ready Score or a value derived from it.
 *
 * The app syncs the score's baselines next to it (`ready_score_7d`, `_30d`,
 * `_90d`) and a calculation marker (`ready_score_calc_version`), so an exact
 * match on {@link READY_SCORE_METRIC_KEY} let a hidden score's baselines
 * through. Every key in the `ready_score_` family counts.
 */
export function isReadyScoreMetricKey(metricKey: unknown): boolean {
  return (
    typeof metricKey === 'string' &&
    (metricKey === READY_SCORE_METRIC_KEY || metricKey.startsWith(`${READY_SCORE_METRIC_KEY}_`))
  );
}

/**
 * Strip Ready Score rows (the score and its baselines, see
 * {@link isReadyScoreMetricKey}) from a tool result when the user has hidden that score.
 *
 * An instruction alone would be advisory — the model would still be handed the
 * number and asked politely not to use it. In the app `hide` means the score is
 * suppressed *everywhere*, so the data is withheld here too and the instruction
 * only covers what a model might infer.
 *
 * Applied centrally to every tool result rather than per handler, so a tool
 * added later cannot forget it. Operates on the servers' shared `{ rows }`
 * convention and returns the input untouched for anything else.
 *
 * Note this filters *after* a handler applied its `limit`, so a hiding user can
 * receive fewer rows than they asked for. That is deliberate: re-querying to
 * backfill would leak the hidden rows' existence through the row count. Only
 * `daily_metrics` reads can carry the key, and none of them paginate by count,
 * so no cursor is affected.
 */
export function withoutHiddenScores(result: unknown, prefs: UserPreferences): unknown {
  if (!hidesReadyScore(prefs)) return result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const rows = (result as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return result;

  const kept = rows.filter(
    (row) =>
      !row ||
      typeof row !== 'object' ||
      !isReadyScoreMetricKey((row as Record<string, unknown>).metricKey),
  );
  return kept.length === rows.length ? result : { ...result, rows: kept };
}

const MEASUREMENT_GUIDANCE: Record<MeasurementSystem, string> = {
  metric:
    'Distances are metres/kilometres, weights kilograms, heights centimetres — present them as stored.',
  imperial:
    'Convert distances to miles, weights to pounds and heights to feet/inches before presenting them.',
};

const ENERGY_GUIDANCE: Record<EnergyUnit, string> = {
  kcal: 'Energy is kilocalories — present it as stored, labelled "kcal".',
  cal: 'Energy is kilocalories — present the same number labelled "Calories".',
  kj: 'Convert energy from kilocalories to kilojoules (x 4.184) before presenting it.',
};

const CLOCK_GUIDANCE: Record<ClockFormat, string> = {
  '12h': 'Write times of day on a 12-hour clock with am/pm.',
  '24h': 'Write times of day on a 24-hour clock.',
};

const DURATION_GUIDANCE: Record<DurationFormat, string> = {
  unit: 'Write durations as "1h 20m".',
  clock: 'Write durations as "01:20".',
};

const BAND_WORDS =
  'band words — poor, fair, good or excellent, and for Load under, optimal or over';

/**
 * How the MCP tools give scores. The servers store Ready, Load and the Load parts, the sleep-session
 * `sleepScore` and the activity Load fields at ten times the app's value (the old app's 0 to 100 scale, kept by
 * the new app's mirror). The MCP read layer (`@zykeco/data-api`, `app-scale.ts`) divides them before
 * answering, so the typed tools hand out the numbers the app shows, and this note says so. Both MCP servers
 * repeat it in their score-carrying tool descriptions, so a client without synced preferences reads it too.
 */
export const SCORE_SCALE_NOTE =
  'The typed tools (list_daily_metrics, list_sleep_sessions, list_activities, get_activity) give Ready, Sleep and Load scores, the Load parts and the score fields of sleep sessions and activities on the scale the app shows (e.g. 7.1). When one is given as a number, give it as it is, rounded to one decimal: never multiply it by 10 or call a score out of 100.';

/**
 * `query_collection` returns stored records unconverted: its filters compare stored values in SQL, so its
 * answers must use the same numbers. Its description carries this note instead of {@link SCORE_SCALE_NOTE}.
 */
export const STORED_SCORE_NOTE =
  'Values are returned as stored and not converted: scores here are not on the scale the app shows. For Ready, Sleep and Load scores, use the specialized list_* and get_activity tools, which give them as the app shows them.';

/**
 * The guidance is attached to every tool result, `query_collection`'s included, whose scores are stored values.
 * So the numbers line says where the app-scale rule stops, and sends the client to a typed tool for a score.
 */
const RAW_QUERY_SCORE_RULE =
  'query_collection returns stored values, not on that scale: never quote a score from its results; read the score with a typed tool instead.';

const SCORE_GUIDANCE: Record<ScoreDisplayMode, string> = {
  numbers: `Composite scores (Ready, Sleep, Load) may be given as numbers. ${SCORE_SCALE_NOTE} ${RAW_QUERY_SCORE_RULE}`,
  wording: `The user asked not to see score numbers. Describe the composite scores (Ready, Sleep, Load) with ${BAND_WORDS} — never the numeric value, and never a numeric target range.`,
  hide: `The user has hidden the Ready Score. Never state, imply or refer to a Ready Score value, band or trend, and do not offer to look it up; its rows are already withheld from tool results. Sleep and Load remain available but must be described with ${BAND_WORDS} — never as numbers, and never with a numeric target range.`,
};

const ASSESSMENT_BAND_WORDS = joinOr(ASSESSMENT_BANDS.map((band) => band.replaceAll('_', ' ')));
const ASSESSMENT_LIMIT = 'Never turn it into an age result or a risk statement.';
const ASSESSMENT_AS_WORD = `Describe the weekly Assessment with its band word (${ASSESSMENT_BAND_WORDS}) rather than its signed value. ${ASSESSMENT_LIMIT}`;

/**
 * The weekly Assessment is not one of the composite scores: hiding the Ready
 * Score never withholds it. It follows the same choice between a number and a
 * word, so its line sits right after the score line.
 */
const ASSESSMENT_GUIDANCE: Record<ScoreDisplayMode, string> = {
  numbers: `The weekly Assessment (-5.0 to +5.0, 0 meets the reference for the user's age and sex) may be given as its signed value with one decimal, e.g. +2.4, together with its band word. ${ASSESSMENT_LIMIT}`,
  wording: ASSESSMENT_AS_WORD,
  hide: ASSESSMENT_AS_WORD,
};

/**
 * The guidance both MCP servers hand an AI client, as direct instructions rather
 * than a data dump — the caller receives the structured {@link UserPreferences}
 * alongside it.
 *
 * Every line is omitted when its field is `null`, and the whole string is empty
 * when nothing has been synced, so a client is told about the user's choices
 * only where there are choices to report.
 */
export function renderPreferenceInstructions(prefs: UserPreferences): string {
  if (!hasUserPreferences(prefs)) return '';

  const lines = ['This user has display preferences. Honour them in every answer:'];

  if (prefs.units.measurement) lines.push(`- ${MEASUREMENT_GUIDANCE[prefs.units.measurement]}`);
  if (prefs.units.energy) lines.push(`- ${ENERGY_GUIDANCE[prefs.units.energy]}`);
  if (prefs.units.clock) lines.push(`- ${CLOCK_GUIDANCE[prefs.units.clock]}`);
  if (prefs.units.duration) lines.push(`- ${DURATION_GUIDANCE[prefs.units.duration]}`);
  if (prefs.scoreDisplayMode) lines.push(`- ${SCORE_GUIDANCE[prefs.scoreDisplayMode]}`);
  if (prefs.scoreDisplayMode) lines.push(`- ${ASSESSMENT_GUIDANCE[prefs.scoreDisplayMode]}`);
  if (prefs.language) {
    lines.push(
      `- The app is in "${prefs.language}"; answer in that language unless asked otherwise.`,
    );
  }
  if (prefs.weekStartsOn) lines.push(`- Weeks start on ${prefs.weekStartsOn}.`);
  if (prefs.pinnedMetrics && prefs.pinnedMetrics.length > 0) {
    lines.push(
      `- Pinned to the user's home screen, i.e. what they track most closely: ${prefs.pinnedMetrics.join(', ')}.`,
    );
  }

  lines.push(
    'Values in tool results are always canonical (metric, kcal, seconds, UTC) — the conversions above are yours to apply.',
  );

  return lines.join('\n');
}
