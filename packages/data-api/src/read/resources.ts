import {
  createLogDefinitionIndex,
  readLogDefinitions,
  readLogEntry,
  type LogDefinitionRead,
} from '@zykeco/sync-protocol';

import { frag, jx, marks, parseJsonColumn, type Frag } from '../sql.js';
import type { ReadContext } from './context.js';
import type { ListParams, ListResourceDef } from './list.js';
import { canonicalMetricKey, metricKeyAliases } from './metric-keys.js';
import { inferValueType } from './metric-types.js';
import { assessmentAnchors, finiteOrNull, flag, jsonText, mapKeys } from './normalize.js';
import { flatten, type RecordRow } from './records.js';
import { formatHmsFromSeconds } from './transforms.js';

const DAY_MS = 86_400_000;

/** `metricKey IN (every stored spelling of every requested metric)`. */
function metricFilter(params: ListParams): Frag | undefined {
  if (!params.metric || params.metric.length === 0) return undefined;
  const aliases = [...new Set(params.metric.flatMap(metricKeyAliases))];
  return frag(`${jx('metricKey')} IN (${marks(aliases.length)})`, ...aliases);
}

function metricRow(r: RecordRow): Record<string, unknown> {
  const row = flatten(r);
  const key = typeof row.metricKey === 'string' ? canonicalMetricKey(row.metricKey) : null;
  return { ...row, metricKey: key, valueType: key === null ? 'unknown' : inferValueType(key) };
}

/**
 * `metricKey IN (...)` for the Assessment metrics. Their keys are their own
 * vocabulary, so no daily-metric aliasing applies.
 */
function assessmentMetricFilter(params: ListParams): Frag | undefined {
  if (!params.metric || params.metric.length === 0) return undefined;
  const keys = [...new Set(params.metric)];
  return frag(`${jx('metricKey')} IN (${marks(keys.length)})`, ...keys);
}

/** `deviceId = ?`. The app sends device ids as text; old rows may carry an integer. */
function deviceFilter(params: ListParams): Frag | undefined {
  if (params.deviceId === undefined) return undefined;
  const n = /^\d{1,15}$/.test(params.deviceId) ? Number(params.deviceId) : null;
  return n === null
    ? frag(`${jx('deviceId')} = ?`, params.deviceId)
    : frag(`${jx('deviceId')} IN (?, ?)`, params.deviceId, n);
}

/** An Assessment snapshot: `calibrating` as a boolean. */
export function assessmentSnapshotRow(r: RecordRow): Record<string, unknown> {
  const row = flatten(r);
  mapKeys(row, ['calibrating'], flag);
  return row;
}

/** An Assessment metric: `anchors` as an object, also when the app sent it as text, or null. */
export function assessmentMetricRow(r: RecordRow): Record<string, unknown> {
  const row = flatten(r);
  mapKeys(row, ['anchors'], assessmentAnchors);
  return row;
}

/** `name` + `Tz`: the instant (UTC ms) as ISO 8601 with the offset active then. */
function addTz(
  row: Record<string, unknown>,
  ctx: ReadContext,
  pairs: readonly (readonly [source: string, target: string, unit?: 's'])[],
): void {
  for (const [source, target, unit] of pairs) {
    const v = finiteOrNull(row[source]);
    row[target] = v === null ? null : ctx.tz.isoAt(unit === 's' ? v * 1000 : v);
  }
}

function withSpanTz(item: unknown, ctx: ReadContext): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const span = { ...(item as Record<string, unknown>) };
  addTz(span, ctx, [
    ['startS', 'startTz', 's'],
    ['endS', 'endTz', 's'],
  ]);
  return span;
}

function sleepSession(r: RecordRow, ctx: ReadContext): Record<string, unknown> {
  const row = flatten(r);
  addTz(row, ctx, [
    ['sleepOnsetS', 'sleepOnsetTz', 's'],
    ['wakeTimeS', 'wakeTimeTz', 's'],
  ]);
  for (const [source, target] of [
    ['wasoS', 'wasoR'],
    ['restorativeSleepS', 'restorativeSleepR'],
    ['sleepDeficitS', 'sleepDeficitR'],
  ] as const) {
    const v = finiteOrNull(row[source]);
    row[target] = v === null ? null : formatHmsFromSeconds(v);
  }
  row.cycles = Array.isArray(row.cycles) ? row.cycles.map((c) => withSpanTz(c, ctx)) : [];
  row.disturbances = Array.isArray(row.disturbances)
    ? row.disturbances.map((d) => withSpanTz(d, ctx))
    : [];
  mapKeys(row, ['isManual'], flag);
  return row;
}

function activity(r: RecordRow, ctx: ReadContext): Record<string, unknown> {
  const row = flatten(r);
  addTz(row, ctx, [
    ['startedAtUtc', 'startedAtTz'],
    ['endedAtUtc', 'endedAtTz'],
  ]);
  mapKeys(row, ['hrZoneDistribution', 'recoveryMinutes', 'paceMinutes'], jsonText);
  mapKeys(row, ['isLive', 'draftDetected', 'isDeleted'], flag);
  if (Object.hasOwn(r, 'attachment')) row.attachment = r.attachment ?? null;
  return row;
}

type DefinitionMeta = Pick<LogDefinitionRead, 'label' | 'fields'>;

type DefinitionIndex = ReturnType<typeof createLogDefinitionIndex>;
const definitionIndexes = new WeakMap<ReadContext, DefinitionIndex>();

/** The user's Daily Log definitions, indexed once per request rather than once per row. */
export function definitionIndex(ctx: ReadContext): DefinitionIndex {
  let index = definitionIndexes.get(ctx);
  if (!index) {
    index = createLogDefinitionIndex(readLogDefinitions(parseJsonColumn(ctx.profile?.payload)));
    definitionIndexes.set(ctx, index);
  }
  return index;
}

function logEntry(r: RecordRow, ctx: ReadContext): Record<string, unknown> | null {
  const entry = readLogEntry(r.payload);
  // A row the narrowing rejects has no day or no definition to present: it is
  // dropped rather than shown with the raw value the check refused.
  if (entry === null) return null;
  const definition = definitionIndex(ctx).get(entry.definitionId);
  return {
    ...flatten(r),
    definitionId: entry.definitionId,
    isoDate: entry.isoDate,
    recordedAt: entry.recordedAt,
    values: entry.values,
    source: entry.source,
    createdAt: entry.createdAt,
    recordedAtTz: entry.recordedAt === null ? null : ctx.tz.isoAt(entry.recordedAt),
    definitionLabel: definition?.label ?? null,
  };
}

/**
 * `?include=definitions`: the field metadata of the definitions the page names,
 * once per definition. Built in a Map, so an id such as `__proto__` stays a key.
 * A definition missing from the map is the normal case for an untouched
 * catalog entry: its wording ships inside the app, not on the server.
 */
function logDefinitions(
  data: Record<string, unknown>[],
  ctx: ReadContext,
  params: ListParams,
): Record<string, unknown> {
  if (!params.include?.includes('definitions')) return {};
  const index = definitionIndex(ctx);
  const referenced = new Map<string, DefinitionMeta>();
  for (const row of data) {
    const id = row.definitionId;
    if (typeof id !== 'string' || referenced.has(id)) continue;
    const definition = index.get(id);
    if (definition) referenced.set(id, { label: definition.label, fields: definition.fields });
  }
  return { definitions: Object.fromEntries(referenced) };
}

const plain = (r: RecordRow): Record<string, unknown> => flatten(r);

/** Every typed list resource under `/v1/data`, by path segment. */
export const LIST_RESOURCES: readonly ListResourceDef[] = [
  {
    name: 'daily-metrics',
    collection: 'daily_metrics',
    sort: ['isoDate', 'metricKey'],
    range: { key: 'isoDate', kind: 'date' },
    filters: (p) => [metricFilter(p)],
    hideScores: true,
    present: metricRow,
  },
  {
    name: 'weekly-metrics',
    collection: 'weekly_metrics',
    sort: ['weekStartIsoDate', 'metricKey'],
    range: { key: 'weekStartIsoDate', kind: 'date' },
    filters: (p) => [metricFilter(p)],
    hideScores: true,
    present: metricRow,
  },
  {
    name: 'sleep-sessions',
    collection: 'sleep_sessions',
    sort: ['isoDate', 'sleepOnsetS'],
    range: { key: 'isoDate', kind: 'date' },
    timezones: true,
    present: sleepSession,
    byId: { attachment: false },
  },
  {
    name: 'activities',
    collection: 'activities',
    sort: ['startedAtUtc'],
    range: { key: 'startedAtUtc', kind: 'instant' },
    timezones: true,
    present: activity,
    byId: { attachment: true },
  },
  {
    name: 'heart-rate',
    collection: 'heart_rate_minute',
    sort: ['minuteStartUtc'],
    range: { key: 'minuteStartUtc', kind: 'instant', required: true, maxSpanMs: 7 * DAY_MS },
    filters: (p) => [deviceFilter(p)],
    timezones: true,
    present: (r, ctx) => {
      const row = flatten(r);
      addTz(row, ctx, [['minuteStartUtc', 'minuteStartTz']]);
      return row;
    },
  },
  {
    name: 'stress-burden',
    collection: 'daily_stress_burden',
    sort: ['isoDate'],
    range: { key: 'isoDate', kind: 'date' },
    timezones: true,
    present: (r, ctx) => {
      const row = flatten(r);
      addTz(row, ctx, [['peakScoreUtc', 'peakScoreTz']]);
      return row;
    },
  },
  {
    name: 'hr-zones',
    collection: 'hr_zone_history',
    sort: ['effectiveFromIsoDate'],
    range: { key: 'effectiveFromIsoDate', kind: 'date' },
    present: plain,
  },
  {
    name: 'log-entries',
    collection: 'log_entries',
    // `recordedAt` is optional in the payload: an entry without one sorts first within its day.
    sort: ['isoDate', { key: 'recordedAt', ifNull: 0 }],
    range: { key: 'isoDate', kind: 'date' },
    filters: (p) => [
      p.definition === undefined ? undefined : frag(`${jx('definitionId')} = ?`, p.definition),
    ],
    timezones: true,
    present: logEntry,
    extra: logDefinitions,
  },
  {
    name: 'body-state-events',
    collection: 'body_state_events',
    sort: ['startedAtUtc'],
    range: { key: 'startedAtUtc', kind: 'instant' },
    timezones: true,
    present: (r, ctx) => {
      const row = flatten(r);
      addTz(row, ctx, [
        ['startedAtUtc', 'startedAtTz'],
        ['endedAtUtc', 'endedAtTz'],
      ]);
      mapKeys(row, ['metadata'], jsonText);
      return row;
    },
  },
  {
    name: 'vo2max-calibrations',
    collection: 'vo2max_calibrations',
    sort: ['recordedAtUtc'],
    range: { key: 'recordedAtUtc', kind: 'instant' },
    timezones: true,
    present: (r, ctx) => {
      const row = flatten(r);
      addTz(row, ctx, [['recordedAtUtc', 'recordedAtTz']]);
      return row;
    },
  },
  {
    name: 'instant-metrics',
    collection: 'instant_metrics',
    sort: ['recordedAtUtc'],
    range: { key: 'recordedAtUtc', kind: 'instant' },
    filters: (p) => [p.kind === undefined ? undefined : frag(`${jx('metricKey')} = ?`, p.kind)],
    timezones: true,
    present: (r, ctx) => {
      const row = flatten(r);
      addTz(row, ctx, [['recordedAtUtc', 'recordedAtTz']]);
      return row;
    },
  },
  {
    name: 'spo2-readings',
    collection: 'spo2_readings',
    sort: ['measuredAtUtc'],
    range: { key: 'measuredAtUtc', kind: 'instant' },
    filters: (p) => [
      deviceFilter(p),
      p.source === undefined ? undefined : frag(`${jx('source')} = ?`, p.source),
    ],
    timezones: true,
    present: (r, ctx) => {
      const row = flatten(r);
      addTz(row, ctx, [['measuredAtUtc', 'measuredAtTz']]);
      return row;
    },
  },
  {
    name: 'assessments',
    collection: 'assessment_snapshots',
    sort: ['weekStartIsoDate'],
    range: { key: 'weekStartIsoDate', kind: 'date' },
    present: assessmentSnapshotRow,
  },
  {
    name: 'assessment-metrics',
    collection: 'assessment_metrics',
    sort: ['weekStartIsoDate', 'metricKey'],
    range: { key: 'weekStartIsoDate', kind: 'date' },
    filters: (p) => [assessmentMetricFilter(p)],
    present: assessmentMetricRow,
  },
  {
    name: 'timezones',
    collection: 'user_timezones',
    sort: ['effectiveFrom'],
    range: { key: 'effectiveFrom', kind: 'instant' },
    present: plain,
  },
];

export function listResourceByName(name: string): ListResourceDef | undefined {
  return LIST_RESOURCES.find((d) => d.name === name);
}

const PROFILE_JSON_TEXT = [
  'pinnedMetrics',
  'customLogDefinitions',
  'favoriteLogDefinitions',
  'sleepPlan',
] as const;
const PROFILE_FLAGS = ['maxHeartRateManually', 'heartRateZonesManually'] as const;

/** The user profile record in its typed shape (JSON text parsed, flags as booleans). */
export function presentProfile(r: RecordRow): Record<string, unknown> {
  const row = flatten(r);
  mapKeys(row, PROFILE_JSON_TEXT, jsonText);
  mapKeys(row, PROFILE_FLAGS, flag);
  if (Array.isArray(row.customLogDefinitions)) {
    row.customLogDefinitions = row.customLogDefinitions.map((d: unknown) => {
      if (!d || typeof d !== 'object' || Array.isArray(d)) return d;
      const definition = { ...(d as Record<string, unknown>) };
      mapKeys(definition, ['fields'], jsonText);
      mapKeys(definition, ['affectsBaseline'], flag);
      return definition;
    });
  }
  return row;
}
