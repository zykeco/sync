import {
  FULL_ACCESS,
  hasUserPreferences,
  isCollection,
  metricBelongsToSnapshot,
  readLogEntry,
  renderPreferenceInstructions,
  type Collection,
  type GroupAccess,
  type LogDefinitionRead,
  type SharingGroup,
  type SharingManifest,
  type Spo2ReadingSource,
  type UserPreferences,
} from '@zykeco/sync-protocol';
import { collectionGroup } from '@zykeco/server-core';

import {
  and,
  bindId,
  collectionLiteral,
  frag,
  jx,
  marks,
  type Frag,
  type SqlClient,
  type SqlStatement,
} from '../sql.js';
import { readInContext, type ReadContext } from './context.js';
import { METRIC_KEY_COLLECTIONS, metricKeyAliases, withCanonicalMetricKey } from './metric-keys.js';
import {
  ACTIVITY_TEN_TIMES_FIELDS,
  SLEEP_SESSION_TEN_TIMES_FIELDS,
  fieldsOnAppScale,
  metricOnAppScale,
} from './app-scale.js';
import { inferValueType } from './metric-types.js';
import { assessmentAnchors, finiteOrNull, flag } from './normalize.js';

import { hiddenScoreFilter } from './preferences.js';
import { loadUserPreferences } from './profile.js';
import { RECORD_COLUMNS, recordOf, type RecordRow } from './records.js';
import { definitionIndex } from './resources.js';
import {
  assertGroupAccessible,
  collectionCondition,
  isReadableCollection,
  projectRecord,
  summarizeAccess,
  withheldFields,
  withheldGroups,
} from './sharing.js';
import { ApiError } from '../errors.js';
import { formatHmsFromSeconds, formatTzIso } from './transforms.js';

/**
 * The reads behind the MCP tools of both sync servers. The tools answer in their
 * own shapes (rows as `{ id, ...payload }`, sleep sessions nested, numeric
 * heart rate cursors, inclusive ranges), which differ from the REST resources,
 * so they get their own functions here, built on the same read layer: one read
 * transaction per call with the profile and the timezone history, the Load
 * metric key aliases, the Daily Log narrowing and definitions, and score hiding
 * in SQL.
 */

export const MCP_DEFAULT_LIMIT = 100;
export const MCP_MAX_LIMIT = 500;

/** Where the two servers' MCP tools answered differently before they shared this module. */
export interface McpReadOptions {
  /**
   * Present legacy `body_load_*` metric keys as `load_*` and match both
   * spellings in a `metricKey` filter (default true).
   */
  canonicalLoadKeys?: boolean | undefined;
  /**
   * How an instant before the first timezone row is decorated: with the oldest
   * row's zone, the app's rule (`oldest`, default), or not at all (`none`).
   */
  zoneBeforeHistory?: 'oldest' | 'none' | undefined;
  /** The `valueType` annotation of a metric key (default {@link inferValueType}). */
  valueType?: ((metricKey: string) => unknown) | undefined;
  /**
   * The connection's effective sharing access: the user's manifest intersected
   * with the connection's scopes (default: everything). Every method reads
   * under it like REST: records of withheld groups are not read, withheld
   * embedded fields are null, a tool of a withheld group rejects with `403
   * not_shared`, and results that left something out carry `withheld`. A
   * server whose access differs per connection builds one reader per request.
   */
  access?: GroupAccess | undefined;
  /**
   * The user's manifest: when given, `getUserPreferences` answers `sharing`
   * (what is shared and what this connection may read).
   */
  manifest?: SharingManifest | undefined;
}

export type McpFilterOp = 'eq' | 'gt' | 'gte' | 'lt' | 'lte';

export interface McpFilter {
  /** A top-level payload key of `[A-Za-z0-9_]`. */
  key: string;
  op: McpFilterOp;
  value: string | number;
}

export interface McpQueryArgs {
  collection: string;
  filters?: readonly McpFilter[] | undefined;
  limit?: number | undefined;
}

export interface McpTimezoneArgs {
  since?: number | undefined;
  until?: number | undefined;
  limit?: number | undefined;
}

export interface McpDateRangeArgs {
  isoDateFrom?: string | undefined;
  isoDateTo?: string | undefined;
  limit?: number | undefined;
}

export interface McpDailyMetricArgs extends McpDateRangeArgs {
  metricKey?: string | undefined;
}

export interface McpWeeklyMetricArgs {
  weekStartFrom?: string | undefined;
  weekStartTo?: string | undefined;
  metricKey?: string | undefined;
  limit?: number | undefined;
}

export interface McpHeartRateArgs {
  fromUtcMs?: number | undefined;
  toUtcMs?: number | undefined;
  deviceId?: number | string | undefined;
  cursor?: number | undefined;
  limit?: number | undefined;
}

export interface McpSpo2Args {
  /** Earliest `measuredAtUtc` (UTC ms, inclusive). */
  fromUtcMs?: number | undefined;
  /** Latest `measuredAtUtc` (UTC ms, inclusive). */
  toUtcMs?: number | undefined;
  /** Text as stored: a serial can start with a zero. */
  deviceId?: string | undefined;
  source?: Spo2ReadingSource | undefined;
  limit?: number | undefined;
}

export interface McpHrZoneArgs {
  effectiveFromDate?: string | undefined;
  limit?: number | undefined;
}

export interface McpActivityArgs {
  startedFromUtcMs?: number | undefined;
  startedToUtcMs?: number | undefined;
  limit?: number | undefined;
}

export interface McpLogEntryArgs extends McpDateRangeArgs {
  definitionId?: string | undefined;
}

export interface McpAssessmentArgs {
  /** First `weekStartIsoDate` (ISO date, inclusive). */
  from?: string | undefined;
  /** Last `weekStartIsoDate` (ISO date, inclusive). */
  to?: string | undefined;
  /**
   * Nest the per-metric rows under each snapshot (default true): only rows
   * whose `computedAtUtc` equals the snapshot's, so an update still in flight
   * never pairs a new score with the previous inputs.
   */
  includeMetrics?: boolean | undefined;
  /**
   * Nest only these metrics (exact `metricKey`s); all when absent or empty.
   * Filters the nested rows only, never the snapshots, so it does nothing
   * with `includeMetrics: false`.
   */
  metric?: readonly string[] | undefined;
  /**
   * Keep `anchors` and `source` on the nested rows (default false): the
   * reference values and their citation, the largest and most repeated part of
   * a row, which an answer about the ratings does not need.
   */
  includeReferences?: boolean | undefined;
  /**
   * Snapshots, newest first (default 26; at most 52 with the metrics nested,
   * 200 without them).
   */
  limit?: number | undefined;
}

export const MCP_ASSESSMENT_DEFAULT_LIMIT = 26;
/** Without the metrics: one small row per week. */
export const MCP_ASSESSMENT_MAX_LIMIT = 200;
/** With the metrics nested (some 20 rows per week), a year at most, to keep the answer within an AI client's context. */
export const MCP_ASSESSMENT_MAX_LIMIT_WITH_METRICS = 52;

export type McpRow = Record<string, unknown>;

export type McpLogDefinition = Pick<LogDefinitionRead, 'label' | 'fields'>;

export interface McpPreferencesView {
  preferences: Pick<
    UserPreferences,
    'units' | 'weekStartsOn' | 'scoreDisplayMode' | 'language' | 'regionLocale' | 'pinnedMetrics'
  >;
  synced: boolean;
  instructions: string;
  /** With the reader's `manifest` option: what the user shares and what this connection may read. */
  sharing?: ReturnType<typeof summarizeAccess>;
}

/** Set on a result that left records or fields of these groups out. */
export interface McpWithheld {
  withheld?: SharingGroup[];
}

const MCP_READ = Symbol.for('@zykeco/data-api/mcp-read');

/**
 * A tool's result together with the preferences read in the same transaction.
 * The SQL that withholds a hidden Ready Score saw exactly these preferences, so
 * a server filters, attaches and renders guidance from them rather than from a
 * read of its own, which a profile write in between could contradict.
 */
export interface McpRead<T> {
  readonly [MCP_READ]: true;
  result: T;
  preferences: UserPreferences;
}

/** Whether a tool handler's output is an {@link McpRead}. */
export function isMcpRead(value: unknown): value is McpRead<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Partial<McpRead<unknown>>)[MCP_READ] === true
  );
}

function mcpRead<T>(result: T, ctx: Pick<ReadContext, 'prefs'>): McpRead<T> {
  return { [MCP_READ]: true, result, preferences: ctx.prefs };
}

export interface McpReader {
  /** The user's display preferences (all null when none were synced). */
  preferences(): Promise<UserPreferences>;
  queryCollection(args: McpQueryArgs): Promise<McpRead<{ rows: McpRow[] } & McpWithheld>>;
  listUserTimezones(args: McpTimezoneArgs): Promise<McpRead<{ rows: McpRow[] }>>;
  getUserProfile(): Promise<McpRead<{ profile: McpRow | null } & McpWithheld>>;
  getUserPreferences(): Promise<McpRead<McpPreferencesView>>;
  listDailyMetrics(args: McpDailyMetricArgs): Promise<McpRead<{ rows: McpRow[] } & McpWithheld>>;
  listWeeklyMetrics(args: McpWeeklyMetricArgs): Promise<McpRead<{ rows: McpRow[] } & McpWithheld>>;
  listDailyStressBurden(args: McpDateRangeArgs): Promise<McpRead<{ rows: McpRow[] }>>;
  listHeartRateMinute(
    args: McpHeartRateArgs,
  ): Promise<McpRead<{ rows: McpRow[]; nextCursor: number | null }>>;
  /** Single SpO₂ readings, newest first. */
  listSpo2Readings(args: McpSpo2Args): Promise<McpRead<{ rows: McpRow[] }>>;
  listSleepSessions(args: McpDateRangeArgs): Promise<McpRead<{ rows: McpRow[] } & McpWithheld>>;
  listHrZoneHistory(args: McpHrZoneArgs): Promise<McpRead<{ rows: McpRow[] }>>;
  listActivities(args: McpActivityArgs): Promise<McpRead<{ rows: McpRow[] } & McpWithheld>>;
  listLogEntries(
    args: McpLogEntryArgs,
  ): Promise<McpRead<{ rows: McpRow[]; definitions: Record<string, McpLogDefinition> }>>;
  getActivity(args: {
    id: number | string;
  }): Promise<McpRead<{ activity: McpRow | null } & McpWithheld>>;
  /** Weekly Assessment snapshots, newest first, each with its metric rows unless left out. */
  listAssessments(args: McpAssessmentArgs): Promise<McpRead<{ rows: McpRow[] }>>;
}

const OPS: Record<McpFilterOp, string> = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function limitOf(n: number | undefined): number {
  if (n === undefined) return MCP_DEFAULT_LIMIT;
  return Math.min(Math.max(1, n), MCP_MAX_LIMIT);
}

/** MCP's row shape: the payload lifted next to the envelope `id` (a payload `id` wins). */
function lift(r: RecordRow): McpRow {
  return { id: r.id, ...r.payload };
}

/** An activity with its Load fields on the app scale (see `app-scale.ts`). */
function activityRow(r: RecordRow): McpRow {
  return fieldsOnAppScale(lift(r), ACTIVITY_TEN_TIMES_FIELDS);
}

/** The two fields the protocol's pairing rule reads, from a lifted row (stored values, so narrowed here). */
function pairing(row: McpRow): { weekStartIsoDate: string; computedAtUtc: number | null } {
  return {
    weekStartIsoDate: String(row.weekStartIsoDate),
    computedAtUtc: finiteOrNull(row.computedAtUtc),
  };
}

interface Query {
  collection: string;
  where?: readonly (Frag | undefined)[];
  orderBy?: readonly string[];
  limit: number;
  attachment?: boolean;
  timezones?: boolean;
}

/**
 * One read transaction: the rows of `query` with the profile, and the zones
 * when asked for, read and projected under `access`.
 */
async function select(
  client: SqlClient,
  query: Query,
  access: GroupAccess,
): Promise<{ rows: RecordRow[]; ctx: ReadContext }> {
  const where = and(
    frag(`collection = ${collectionLiteral(query.collection)}`),
    ...(query.where ?? []),
    collectionCondition(query.collection, access),
  );
  const columns = query.attachment ? `${RECORD_COLUMNS}, attachment` : RECORD_COLUMNS;
  const order = query.orderBy?.length ? ` ORDER BY ${query.orderBy.join(', ')}` : '';
  const { ctx, results } = await readInContext(
    client,
    [
      {
        sql: `SELECT ${columns} FROM records WHERE ${where.sql}${order} LIMIT ?`,
        args: [...where.args, query.limit],
      },
    ],
    { timezones: query.timezones ?? false, access },
  );
  const rows = (results[0] ?? []).flatMap((row) => {
    const shared = projectRecord(recordOf(row), access);
    return shared ? [shared] : [];
  });
  return { ctx, rows };
}

const when = (value: unknown, condition: () => Frag): Frag | undefined =>
  value === undefined || value === '' ? undefined : condition();

export function createMcpReader(client: SqlClient, options: McpReadOptions = {}): McpReader {
  const canonical = options.canonicalLoadKeys ?? true;
  const zoneRule = options.zoneBeforeHistory ?? 'oldest';
  const valueType = options.valueType ?? inferValueType;
  const access = options.access ?? FULL_ACCESS;
  const hidden = frag(hiddenScoreFilter(jx('metricKey')));

  /** Rejects a tool of a whole group this connection may not read; metric collections are filtered instead. */
  function assertReadable(collection: string): void {
    const group = collectionGroup(collection);
    if (group !== null) assertGroupAccessible(group, access);
  }

  /** `{ withheld }` when `access` withholds groups records of `collection` can carry. */
  function withheld(collection: Collection): McpWithheld {
    const groups = withheldGroups([collection], access);
    return groups.length > 0 ? { withheld: groups } : {};
  }

  /** {@link select} under this reader's access, after refusing a withheld whole group. */
  const read = (query: Query) => {
    assertReadable(query.collection);
    return select(client, query, access);
  };

  /** `metricKey` is `key`, or with the Load aliases any stored spelling of it. */
  function metricKeyIs(key: string): Frag {
    const keys = canonical ? metricKeyAliases(key) : [key];
    return frag(`${jx('metricKey')} IN (${marks(keys.length)})`, ...keys);
  }

  function metricKeyed(row: McpRow): McpRow {
    return canonical ? withCanonicalMetricKey(row) : row;
  }

  /**
   * A metric row; a daily one on the app scale (see `app-scale.ts`). Only the daily metrics are stored at ten
   * times: weekly metrics carry no such contract (the app writes them as computed), and `query_collection`
   * keeps stored values.
   */
  function metricRow(r: RecordRow, collection: 'daily_metrics' | 'weekly_metrics'): McpRow {
    const lifted = metricKeyed(lift(r));
    const row = collection === 'daily_metrics' ? metricOnAppScale(lifted) : lifted;
    return { ...row, valueType: valueType(String(row.metricKey ?? '')) };
  }

  /** The instant as ISO 8601 with the offset in effect then, or null. */
  function zoneIso(ctx: ReadContext, utcMs: number): string | null {
    const zone = ctx.tz.resolveAt(utcMs);
    if (!zone || (zoneRule === 'none' && zone.effectiveFrom > utcMs)) return null;
    return formatTzIso(utcMs, zone.utcOffsetMinutes);
  }

  async function listMetrics(
    collection: 'daily_metrics' | 'weekly_metrics',
    dateKey: string,
    from: string | undefined,
    to: string | undefined,
    metricKey: string | undefined,
    limit: number | undefined,
  ): Promise<McpRead<{ rows: McpRow[] }>> {
    const date = jx(dateKey);
    const { rows, ctx } = await read({
      collection,
      where: [
        when(from, () => frag(`${date} >= ?`, from!)),
        when(to, () => frag(`${date} <= ?`, to!)),
        when(metricKey, () => metricKeyIs(metricKey!)),
        hidden,
      ],
      orderBy: [`${date} DESC`, `${jx('metricKey')} ASC`],
      limit: limitOf(limit),
    });
    return mcpRead(
      { rows: rows.map((r) => metricRow(r, collection)), ...withheld(collection) },
      ctx,
    );
  }

  /**
   * A sleep session nested as `{ id, updatedAt, payload }`, its instants
   * decorated with their zone and its durations as `hh:mm:ss`; a decoration is
   * added only where its source value is a finite number.
   */
  function sleepSession(r: RecordRow, ctx: ReadContext): McpRow {
    const payload = r.payload;
    const decorated: McpRow = fieldsOnAppScale({ ...payload }, SLEEP_SESSION_TEN_TIMES_FIELDS);
    const sleepOnsetS = finiteOrNull(payload.sleepOnsetS);
    const wakeTimeS = finiteOrNull(payload.wakeTimeS);
    const wasoS = finiteOrNull(payload.wasoS);
    const restorativeSleepS = finiteOrNull(payload.restorativeSleepS);
    const sleepDeficitS = finiteOrNull(payload.sleepDeficitS);
    if (sleepOnsetS !== null) decorated.sleepOnsetTz = zoneIso(ctx, sleepOnsetS * 1000);
    if (wakeTimeS !== null) decorated.wakeTimeTz = zoneIso(ctx, wakeTimeS * 1000);
    if (wasoS !== null) decorated.wasoR = formatHmsFromSeconds(wasoS);
    if (restorativeSleepS !== null) {
      decorated.restorativeSleepR = formatHmsFromSeconds(restorativeSleepS);
    }
    if (sleepDeficitS !== null) decorated.sleepDeficitR = formatHmsFromSeconds(sleepDeficitS);
    const cycles: unknown[] = Array.isArray(payload.cycles) ? payload.cycles : [];
    decorated.cycles = cycles.map((c) => {
      if (!c || typeof c !== 'object') return c;
      const cycle = c as McpRow;
      const startS = finiteOrNull(cycle.startS);
      const endS = finiteOrNull(cycle.endS);
      return {
        ...cycle,
        ...(startS !== null ? { startTz: zoneIso(ctx, startS * 1000) } : {}),
        ...(endS !== null ? { endTz: zoneIso(ctx, endS * 1000) } : {}),
      };
    });
    return { id: r.id, updatedAt: r.updatedAt, payload: decorated };
  }

  const reader: McpReader = {
    preferences: () => loadUserPreferences(client),

    async queryCollection(args) {
      if (!isCollection(args.collection)) {
        const { ctx } = await readInContext(client, [], { access });
        return mcpRead({ rows: [] }, ctx);
      }
      const collection = args.collection;
      // The same collections the servers offer in the tool's input schema
      // (`mcpQueryCollections`): a metric collection with no readable key group
      // is refused like a withheld whole-group collection.
      if (!isReadableCollection(collection, access)) {
        assertReadable(collection);
        throw new ApiError(
          403,
          'not_shared',
          `${collection} holds no data this connection may read: the user does not share it, or this connection was not granted it`,
          { collection },
        );
      }
      const metricRows = METRIC_KEY_COLLECTIONS.has(collection);
      const fields = withheldFields(collection, access);
      const where = (args.filters ?? []).map((f) =>
        // A withheld field reads as null for this connection, and null matches no filter.
        fields.has(f.key)
          ? frag('0')
          : metricRows && f.key === 'metricKey' && f.op === 'eq' && typeof f.value === 'string'
            ? metricKeyIs(f.value)
            : frag(`${jx(f.key)} ${OPS[f.op] ?? '='} ?`, f.value),
      );
      const { rows, ctx } = await read({
        collection,
        where: [...where, metricRows ? hidden : undefined],
        limit: limitOf(args.limit),
      });
      return mcpRead(
        {
          rows: rows.map((r) => (metricRows ? metricKeyed(lift(r)) : lift(r))),
          ...withheld(collection),
        },
        ctx,
      );
    },

    async listUserTimezones(args) {
      const ef = jx('effectiveFrom');
      const { rows, ctx } = await read({
        collection: 'user_timezones',
        where: [
          when(args.since, () => frag(`${ef} >= ?`, args.since!)),
          when(args.until, () => frag(`${ef} <= ?`, args.until!)),
        ],
        orderBy: [`${ef} DESC`],
        limit: limitOf(args.limit),
      });
      return mcpRead({ rows: rows.map(lift) }, ctx);
    },

    async getUserProfile() {
      const { rows, ctx } = await read({ collection: 'user_profile', limit: 1 });
      return mcpRead({ profile: rows[0] ? lift(rows[0]) : null, ...withheld('user_profile') }, ctx);
    },

    async getUserPreferences() {
      const { ctx } = await readInContext(client, [], { access });
      const prefs = ctx.prefs;
      return mcpRead(
        {
          // `rawUnits` is left out: `'default'` means something only to the
          // device that wrote it, and `units` already holds the resolved value.
          preferences: {
            units: prefs.units,
            weekStartsOn: prefs.weekStartsOn,
            scoreDisplayMode: prefs.scoreDisplayMode,
            language: prefs.language,
            regionLocale: prefs.regionLocale,
            pinnedMetrics: prefs.pinnedMetrics,
          },
          synced: hasUserPreferences(prefs),
          instructions: renderPreferenceInstructions(prefs),
          ...(options.manifest ? { sharing: summarizeAccess(options.manifest, access) } : {}),
        },
        ctx,
      );
    },

    listDailyMetrics: (args) =>
      listMetrics(
        'daily_metrics',
        'isoDate',
        args.isoDateFrom,
        args.isoDateTo,
        args.metricKey,
        args.limit,
      ),

    listWeeklyMetrics: (args) =>
      listMetrics(
        'weekly_metrics',
        'weekStartIsoDate',
        args.weekStartFrom,
        args.weekStartTo,
        args.metricKey,
        args.limit,
      ),

    async listDailyStressBurden(args) {
      const isoDate = jx('isoDate');
      const { rows, ctx } = await read({
        collection: 'daily_stress_burden',
        where: [
          when(args.isoDateFrom, () => frag(`${isoDate} >= ?`, args.isoDateFrom!)),
          when(args.isoDateTo, () => frag(`${isoDate} <= ?`, args.isoDateTo!)),
        ],
        orderBy: [`${isoDate} DESC`],
        limit: limitOf(args.limit),
        timezones: true,
      });
      return mcpRead(
        {
          rows: rows.map((r) => {
            const row = lift(r);
            const peak = finiteOrNull(row.peakScoreUtc);
            return { ...row, peakScoreTz: peak === null ? null : zoneIso(ctx, peak) };
          }),
        },
        ctx,
      );
    },

    async listHeartRateMinute(args) {
      const limit = limitOf(args.limit);
      const minute = jx('minuteStartUtc');
      const { rows, ctx } = await read({
        collection: 'heart_rate_minute',
        where: [
          when(args.fromUtcMs, () => frag(`${minute} >= ?`, args.fromUtcMs!)),
          when(args.toUtcMs, () => frag(`${minute} <= ?`, args.toUtcMs!)),
          when(args.deviceId, () => frag(`${jx('deviceId')} = ?`, args.deviceId!)),
          when(args.cursor, () => frag(`${minute} > ?`, args.cursor!)),
        ],
        orderBy: [`${minute} ASC`],
        limit,
        timezones: true,
      });
      const decorated = rows.map((r) => {
        const row = lift(r);
        const m = finiteOrNull(row.minuteStartUtc);
        return { ...row, minuteStartTz: m === null ? null : zoneIso(ctx, m) };
      });
      const last = rows.at(-1);
      const lastMinute = last ? finiteOrNull(last.payload.minuteStartUtc) : null;
      return mcpRead(
        { rows: decorated, nextCursor: rows.length === limit ? lastMinute : null },
        ctx,
      );
    },

    async listSpo2Readings(args) {
      const measured = jx('measuredAtUtc');
      const { rows, ctx } = await read({
        collection: 'spo2_readings',
        where: [
          when(args.fromUtcMs, () => frag(`${measured} >= ?`, args.fromUtcMs!)),
          when(args.toUtcMs, () => frag(`${measured} <= ?`, args.toUtcMs!)),
          when(args.deviceId, () => frag(`${jx('deviceId')} = ?`, args.deviceId!)),
          when(args.source, () => frag(`${jx('source')} = ?`, args.source!)),
        ],
        orderBy: [`${measured} DESC`, 'id DESC'],
        limit: limitOf(args.limit),
        timezones: true,
      });
      return mcpRead(
        {
          rows: rows.map((r) => {
            const row = lift(r);
            const at = finiteOrNull(row.measuredAtUtc);
            return { ...row, measuredAtTz: at === null ? null : zoneIso(ctx, at) };
          }),
        },
        ctx,
      );
    },

    async listSleepSessions(args) {
      const isoDate = jx('isoDate');
      const { rows, ctx } = await read({
        collection: 'sleep_sessions',
        where: [
          when(args.isoDateFrom, () => frag(`${isoDate} >= ?`, args.isoDateFrom!)),
          when(args.isoDateTo, () => frag(`${isoDate} <= ?`, args.isoDateTo!)),
        ],
        orderBy: [`${isoDate} DESC`],
        limit: limitOf(args.limit),
        timezones: true,
      });
      return mcpRead(
        { rows: rows.map((r) => sleepSession(r, ctx)), ...withheld('sleep_sessions') },
        ctx,
      );
    },

    async listHrZoneHistory(args) {
      const eff = jx('effectiveFromIsoDate');
      const { rows, ctx } = await read({
        collection: 'hr_zone_history',
        where: [when(args.effectiveFromDate, () => frag(`${eff} >= ?`, args.effectiveFromDate!))],
        orderBy: [`${eff} DESC`],
        limit: limitOf(args.limit),
      });
      return mcpRead({ rows: rows.map(lift) }, ctx);
    },

    async listActivities(args) {
      const started = jx('startedAtUtc');
      const { rows, ctx } = await read({
        collection: 'activities',
        where: [
          when(args.startedFromUtcMs, () => frag(`${started} >= ?`, args.startedFromUtcMs!)),
          when(args.startedToUtcMs, () => frag(`${started} <= ?`, args.startedToUtcMs!)),
        ],
        orderBy: [`${started} DESC`],
        limit: limitOf(args.limit),
      });
      return mcpRead({ rows: rows.map((r) => activityRow(r)), ...withheld('activities') }, ctx);
    },

    async listLogEntries(args) {
      const isoDate = jx('isoDate');
      const { rows, ctx } = await read({
        collection: 'log_entries',
        where: [
          when(args.isoDateFrom, () => frag(`${isoDate} >= ?`, args.isoDateFrom!)),
          when(args.isoDateTo, () => frag(`${isoDate} <= ?`, args.isoDateTo!)),
          when(args.definitionId, () => frag(`${jx('definitionId')} = ?`, args.definitionId!)),
        ],
        orderBy: [`${isoDate} DESC`, `${jx('recordedAt')} DESC`],
        limit: limitOf(args.limit),
        timezones: true,
      });
      const index = definitionIndex(ctx);
      // The field metadata of the definitions the page names, once per
      // definition rather than once per row. A Map, so an id such as
      // `__proto__` stays a key; `Object.fromEntries` defines own properties.
      const referenced = new Map<string, McpLogDefinition>();
      const decorated = rows.flatMap((r) => {
        const entry = readLogEntry(r.payload);
        // A row the narrowing rejects has no day or no definition to present:
        // it is dropped rather than shown with the raw value the check refused.
        // The drop lands after LIMIT, so such a row leaves the page one short.
        if (!entry) return [];
        const definition = index.get(entry.definitionId);
        if (definition && !referenced.has(entry.definitionId)) {
          referenced.set(entry.definitionId, {
            label: definition.label,
            fields: definition.fields,
          });
        }
        return [
          {
            // Payload keys this build has no name for travel as stored; every
            // key the narrowing understands is restated from it, so a value it
            // rejected cannot reappear.
            ...lift(r),
            definitionId: entry.definitionId,
            isoDate: entry.isoDate,
            recordedAt: entry.recordedAt,
            values: entry.values,
            source: entry.source,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            recordedAtTz: entry.recordedAt === null ? null : zoneIso(ctx, entry.recordedAt),
            definitionLabel: definition?.label ?? null,
          },
        ];
      });
      return mcpRead({ rows: decorated, definitions: Object.fromEntries(referenced) }, ctx);
    },

    async getActivity(args) {
      // The id as given: the integer 700 and the text "700" are different ids.
      const { rows, ctx } = await read({
        collection: 'activities',
        where: [frag('id = ?', bindId(args.id))],
        limit: 1,
        attachment: true,
      });
      const row = rows[0];
      return mcpRead(
        {
          activity: row ? { ...activityRow(row), attachment: row.attachment ?? null } : null,
          ...withheld('activities'),
        },
        ctx,
      );
    },

    async listAssessments(args) {
      assertReadable('assessment_snapshots');
      const includeMetrics = args.includeMetrics ?? true;
      const includeReferences = args.includeReferences ?? false;
      const requested = args.limit ?? MCP_ASSESSMENT_DEFAULT_LIMIT;
      const max = includeMetrics ? MCP_ASSESSMENT_MAX_LIMIT_WITH_METRICS : MCP_ASSESSMENT_MAX_LIMIT;
      const limit = Math.min(Math.max(1, requested), max);
      const weekExpr = jx('weekStartIsoDate');
      const snapshotWhere = and(
        frag(`collection = ${collectionLiteral('assessment_snapshots')}`),
        frag(`${weekExpr} IS NOT NULL`),
        when(args.from, () => frag(`${weekExpr} >= ?`, args.from!)),
        when(args.to, () => frag(`${weekExpr} <= ?`, args.to!)),
      );
      // `id` breaks a tie between two records of one week (an id that differs
      // from the payload week), as the REST lists and the index do.
      const page = `${snapshotWhere.sql} ORDER BY ${weekExpr} DESC, id DESC LIMIT ?`;
      const snapshots: SqlStatement = {
        sql: `SELECT ${RECORD_COLUMNS} FROM records WHERE ${page}`,
        args: [...snapshotWhere.args, limit],
      };
      const metricKeys = [...new Set(args.metric ?? [])];
      const metricWhere = and(
        frag(`collection = ${collectionLiteral('assessment_metrics')}`),
        frag(
          `${weekExpr} IN (SELECT ${weekExpr} FROM records WHERE ${page})`,
          ...snapshotWhere.args,
          limit,
        ),
        when(metricKeys.length > 0 ? metricKeys : undefined, () =>
          frag(`${jx('metricKey')} IN (${marks(metricKeys.length)})`, ...metricKeys),
        ),
      );
      // The metric rows of exactly the weeks on the page, read in the same
      // transaction, so a week the app rewrites between two reads cannot pair
      // one week's snapshot with another computation's metrics.
      const metrics: SqlStatement = {
        sql: `SELECT ${RECORD_COLUMNS} FROM records WHERE ${metricWhere.sql} ORDER BY ${weekExpr} DESC, ${jx('metricKey')} ASC, id ASC`,
        args: metricWhere.args,
      };
      const { ctx, results } = await readInContext(
        client,
        includeMetrics ? [snapshots, metrics] : [snapshots],
        { access },
      );
      const byWeek = new Map<string, McpRow[]>();
      for (const r of (results[1] ?? []).map(recordOf)) {
        const row = lift(r);
        if (includeReferences) {
          if (Object.hasOwn(row, 'anchors')) row.anchors = assessmentAnchors(row.anchors);
        } else {
          delete row.anchors;
          delete row.source;
        }
        const key = String(row.weekStartIsoDate);
        const list = byWeek.get(key);
        if (list) list.push(row);
        else byWeek.set(key, [row]);
      }
      const rows = (results[0] ?? []).map(recordOf).map((r) => {
        const row = lift(r);
        if (Object.hasOwn(row, 'calibrating')) row.calibrating = flag(row.calibrating);
        if (includeMetrics) {
          // Snapshots and metrics sync separately, so a recompute of a week can
          // land its snapshot before its metrics: the protocol's pairing rule
          // shows a row only with the computation it came from.
          const snapshot = pairing(row);
          const weekMetrics = byWeek.get(String(row.weekStartIsoDate)) ?? [];
          row.metrics = weekMetrics.filter((m) => metricBelongsToSnapshot(pairing(m), snapshot));
        }
        return row;
      });
      return mcpRead({ rows }, ctx);
    },
  };
  return reader;
}
