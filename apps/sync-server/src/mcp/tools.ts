import { Type } from '@sinclair/typebox';
import {
  createMcpReader,
  MCP_ASSESSMENT_DEFAULT_LIMIT,
  MCP_ASSESSMENT_MAX_LIMIT,
  MCP_ASSESSMENT_MAX_LIMIT_WITH_METRICS,
  mcpQueryCollections,
  type McpFilter,
} from '@zykeco/data-api';
import {
  COLLECTIONS,
  RECORD_ID_MAX_LENGTH,
  RecordId,
  SCORE_SCALE_NOTE,
  SPO2_READING_SOURCES,
  STORED_SCORE_NOTE,
  type GroupAccess,
  type SharingManifest,
  type Spo2ReadingSource,
} from '@zykeco/sync-protocol';

import type { Db } from '../db/client.js';
import { inferValueType } from './metric-types.js';
import type { ToolDefinition } from './server.js';

const Limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 100 }));
const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const UnixMs = Type.Integer({ minimum: 0 });

/**
 * The MCP tools. Their names, input schemas and descriptions live here; every
 * read goes through the read layer of `@zykeco/data-api` (`createMcpReader`),
 * which Zyke Cloud's MCP shares, so the two servers and the REST API read the
 * same records the same way, a hidden Ready Score included.
 *
 * This server keeps three answers of its own: metric keys as stored (no Load
 * aliases), no zone for an instant before the first timezone row, and its own
 * `valueType` rule. Each call reads the zones and the preferences in its own
 * read transaction and answers them with its result, so the dispatch filters
 * and renders its guidance from the very preferences the SQL saw.
 *
 * With `sharing`, every read is limited to the connection's access (records
 * of withheld groups not read, withheld fields null, a tool of a withheld
 * group refused as `not_shared`), and `query_collection` lists only the
 * collections the connection can read. Without it, everything is readable.
 */
export function buildTools(
  db: Db,
  sharing?: { manifest: SharingManifest; access: GroupAccess },
): ToolDefinition[] {
  const reader = createMcpReader(db.$client, {
    canonicalLoadKeys: false,
    zoneBeforeHistory: 'none',
    valueType: inferValueType,
    ...(sharing ? { access: sharing.access, manifest: sharing.manifest } : {}),
  });
  const collections = sharing ? mcpQueryCollections(sharing.access) : [...COLLECTIONS];
  return [
    {
      name: 'query_collection',
      description: `Generic schemaless query over any synced collection. Filters compare JSON payload keys; returns the matching records (payload fields lifted to the top level). Use the specialized list_* tools when you want timezone/duration decoration. ${STORED_SCORE_NOTE}`,
      inputSchema: Type.Object(
        {
          collection: Type.Union(collections.map((c) => Type.Literal(c))),
          filters: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  // Flat payload keys only — the pattern forbids JSON-path
                  // traversal (`a.b`, `a[0]`) so a filter can't reach into
                  // nested/array structure beyond a single top-level field.
                  key: Type.String({ minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_]+$' }),
                  op: Type.Union([
                    Type.Literal('eq'),
                    Type.Literal('gt'),
                    Type.Literal('gte'),
                    Type.Literal('lt'),
                    Type.Literal('lte'),
                  ]),
                  value: Type.Union([Type.String(), Type.Number()]),
                },
                { additionalProperties: false },
              ),
              { maxItems: 8 },
            ),
          ),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      // `value` is bound as is; comparison follows SQLite affinity, so a numeric
      // filter should pass a JS number (e.g. `5`) and a textual one a string
      // (e.g. `"2024-05-19"`), since mixing them risks lexical comparison.
      handler: (args: { collection: string; filters?: McpFilter[]; limit?: number }) =>
        reader.queryCollection(args),
    },

    {
      name: 'list_user_timezones',
      description:
        'List user timezone history entries (initial / travel / DST). Each row records the timezone that became active at `effectiveFrom` (UTC ms).',
      inputSchema: Type.Object(
        {
          since: Type.Optional(UnixMs),
          until: Type.Optional(UnixMs),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: { since?: number; until?: number; limit?: number }) =>
        reader.listUserTimezones(args),
    },

    {
      name: 'get_user_profile',
      description:
        'Return the singleton user profile record, or null if none has been synced. Includes the raw display-preference fields; use get_user_preferences for the normalized view.',
      inputSchema: Type.Object({}, { additionalProperties: false }),
      handler: () => reader.getUserProfile(),
    },

    {
      name: 'get_user_preferences',
      description:
        "The user's display preferences — units to convert to, app language, week start, and how (or whether) composite scores may be shown — plus the guidance text derived from them. These are also attached to every tool result; call this to re-read them after the user changes a setting mid-session.",
      inputSchema: Type.Object({}, { additionalProperties: false }),
      handler: () => reader.getUserPreferences(),
    },

    {
      name: 'list_daily_metrics',
      description: `List daily metrics with a \`valueType\` annotation inferred from the metric key (e.g. sleep_optimum_s → seconds). ${SCORE_SCALE_NOTE}`,
      inputSchema: Type.Object(
        {
          isoDateFrom: Type.Optional(IsoDate),
          isoDateTo: Type.Optional(IsoDate),
          metricKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: {
        isoDateFrom?: string;
        isoDateTo?: string;
        metricKey?: string;
        limit?: number;
      }) => reader.listDailyMetrics(args),
    },

    {
      name: 'list_weekly_metrics',
      description: 'List weekly metrics with `valueType` annotations.',
      inputSchema: Type.Object(
        {
          weekStartFrom: Type.Optional(IsoDate),
          weekStartTo: Type.Optional(IsoDate),
          metricKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: {
        weekStartFrom?: string;
        weekStartTo?: string;
        metricKey?: string;
        limit?: number;
      }) => reader.listWeeklyMetrics(args),
    },

    {
      name: 'list_daily_stress_burden',
      description:
        'List daily stress burden summaries. `peakScoreTz` is the offset-aware ISO string of `peakScoreUtc`.',
      inputSchema: Type.Object(
        {
          isoDateFrom: Type.Optional(IsoDate),
          isoDateTo: Type.Optional(IsoDate),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: { isoDateFrom?: string; isoDateTo?: string; limit?: number }) =>
        reader.listDailyStressBurden(args),
    },

    {
      name: 'list_heart_rate_minute',
      description:
        'List minute-aggregated heart rate rows. `minuteStartTz` is the offset-aware ISO string of `minuteStartUtc`. Use cursor pagination for large windows.',
      inputSchema: Type.Object(
        {
          fromUtcMs: Type.Optional(UnixMs),
          toUtcMs: Type.Optional(UnixMs),
          deviceId: Type.Optional(
            Type.Union([
              Type.Integer(),
              Type.String({ minLength: 1, maxLength: RECORD_ID_MAX_LENGTH }),
            ]),
          ),
          cursor: Type.Optional(UnixMs),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: {
        fromUtcMs?: number;
        toUtcMs?: number;
        deviceId?: number | string;
        cursor?: number;
        limit?: number;
      }) => reader.listHeartRateMinute(args),
    },

    {
      name: 'list_spo2_readings',
      description:
        'List single SpO2 (blood oxygen) readings of a Zyke Band in percent, day and night, newest first. `source` is `automatic` (the band measured on its own) or `on_demand` (the user started it). `measuredAtTz` is the offset-aware ISO string of `measuredAtUtc`; fromUtcMs/toUtcMs are inclusive. `deviceId` is text: pass it exactly as returned. A list with as many rows as `limit` may be cut off: continue with toUtcMs set to the oldest `measuredAtUtc` and skip ids you already have. For one value per day use list_daily_metrics: `spo2`/`spo2_low` cover the night, `spo2_day_avg`/`spo2_day_min`/`spo2_day_max` the whole day (automatic readings only). Wrist readings are less exact than a finger clip and not a diagnosis; do not judge a single low value.',
      inputSchema: Type.Object(
        {
          fromUtcMs: Type.Optional(UnixMs),
          toUtcMs: Type.Optional(UnixMs),
          deviceId: Type.Optional(Type.String({ minLength: 1, maxLength: RECORD_ID_MAX_LENGTH })),
          source: Type.Optional(Type.Union(SPO2_READING_SOURCES.map((s) => Type.Literal(s)))),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: {
        fromUtcMs?: number;
        toUtcMs?: number;
        deviceId?: string;
        source?: Spo2ReadingSource;
        limit?: number;
      }) => reader.listSpo2Readings(args),
    },

    {
      name: 'list_sleep_sessions',
      description: `List sleep sessions with timezone-aware timestamps (sleepOnsetTz, wakeTimeTz, cycle startTz/endTz) and human-readable durations (wasoR, restorativeSleepR, sleepDeficitR as hh:mm:ss). ${SCORE_SCALE_NOTE}`,
      inputSchema: Type.Object(
        {
          isoDateFrom: Type.Optional(IsoDate),
          isoDateTo: Type.Optional(IsoDate),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: { isoDateFrom?: string; isoDateTo?: string; limit?: number }) =>
        reader.listSleepSessions(args),
    },

    {
      name: 'list_hr_zone_history',
      description:
        'List HR zone boundary history. Each row records the bpm lower bounds for zones 1..5 effective from `effectiveFromIsoDate`.',
      inputSchema: Type.Object(
        {
          effectiveFromDate: Type.Optional(IsoDate),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: { effectiveFromDate?: string; limit?: number }) =>
        reader.listHrZoneHistory(args),
    },

    {
      name: 'list_activities',
      description: `List activities (summary only — heart-rate samples are omitted; use get_activity for those). Ordered by start time descending. ${SCORE_SCALE_NOTE}`,
      inputSchema: Type.Object(
        {
          startedFromUtcMs: Type.Optional(UnixMs),
          startedToUtcMs: Type.Optional(UnixMs),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: { startedFromUtcMs?: number; startedToUtcMs?: number; limit?: number }) =>
        reader.listActivities(args),
    },

    {
      name: 'list_log_entries',
      description:
        "List Daily Log entries — the things a user logged for a given day (medication, supplements, illness, a late meal, ...). `isoDate` is the day an entry is attributed to; `recordedAt`/`recordedAtTz` is when it was actually typed, so a backdated entry differs. `definitionId` is either a shipped catalog slug, which is self-descriptive (e.g. `magnesium`), or a user-created `usr_...` id, whose wording appears as `definitionLabel`. Field metadata is returned once in the sibling `definitions` map, keyed by `definitionId` rather than repeated on every row: look a row's `definitionId` up there to learn each value's unit and kind, and to resolve a `select` value, which is stored as that field's stable option `value`, to text through its `options`. A `definitionId` missing from that map is the normal case for an untouched catalog entry, whose wording ships inside the app and never reaches the server — the unit is then genuinely unknown here, so say so rather than assuming one, because guessing milligrams on a medication is worse than admitting the gap. Ordered by day descending.",
      inputSchema: Type.Object(
        {
          isoDateFrom: Type.Optional(IsoDate),
          isoDateTo: Type.Optional(IsoDate),
          definitionId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      handler: (args: {
        isoDateFrom?: string;
        isoDateTo?: string;
        definitionId?: string;
        limit?: number;
      }) => reader.listLogEntries(args),
    },

    {
      name: 'list_assessments',
      description:
        "List weekly Assessment snapshots. The Assessment rates habits and fitness markers against reference values for the user's age and sex on a scale from -5.0 to +5.0 (0 meets the reference, positive is rated more favourably than the reference, negative less favourably), with a trend over the last 4 weeks and per-metric ratings. One row per Monday (weekStartIsoDate), newest first. Filter with from/to (YYYY-MM-DD, inclusive). Each week nests its per-metric rows unless includeMetrics is false; metric limits them to the given metric keys (it filters the nested rows, never the snapshots), and includeReferences adds each metric's reference anchors and their source. limit is " +
        `${MCP_ASSESSMENT_DEFAULT_LIMIT} by default, at most ${MCP_ASSESSMENT_MAX_LIMIT_WITH_METRICS} with the metrics nested and ${MCP_ASSESSMENT_MAX_LIMIT} without. ` +
        'It is not a biological age, a health status or a risk; never present it or its per-metric ratings as one.',
      inputSchema: Type.Object(
        {
          from: Type.Optional(IsoDate),
          to: Type.Optional(IsoDate),
          includeMetrics: Type.Optional(Type.Boolean({ default: true })),
          metric: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 32 }),
          ),
          includeReferences: Type.Optional(Type.Boolean({ default: false })),
          limit: Type.Optional(
            Type.Integer({
              minimum: 1,
              maximum: MCP_ASSESSMENT_MAX_LIMIT,
              default: MCP_ASSESSMENT_DEFAULT_LIMIT,
            }),
          ),
        },
        { additionalProperties: false },
      ),
      handler: (args: {
        from?: string;
        to?: string;
        includeMetrics?: boolean;
        metric?: string[];
        includeReferences?: boolean;
        limit?: number;
      }) => reader.listAssessments(args),
    },

    {
      name: 'get_activity',
      description: `Return a single activity by id (an integer or a string id, as listed), including its heart-rate samples (the \`attachment\`). ${SCORE_SCALE_NOTE}`,
      inputSchema: Type.Object({ id: RecordId }, { additionalProperties: false }),
      handler: (args: { id: RecordId }) => reader.getActivity(args),
    },
  ];
}
