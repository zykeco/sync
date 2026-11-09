import { Type } from '@sinclair/typebox';
import {
  createLogDefinitionIndex,
  hasUserPreferences,
  type LogDefinitionRead,
  readLogDefinitions,
  readLogEntry,
  RECORD_ID_MAX_LENGTH,
  RecordId,
  renderPreferenceInstructions,
  type UserLogDefinitions,
} from '@zykeco/sync-protocol';
import { and, eq, sql, type SQL } from 'drizzle-orm';

import { COLLECTIONS } from '../collections.js';
import type { Db } from '../db/client.js';
import { records } from '../db/schema.js';
import { inferValueType } from './metric-types.js';
import type { PreferencesResolver } from './preferences.js';
import type { ToolDefinition } from './server.js';
import type { TimezoneResolver } from './timezones.js';
import { formatHmsFromSeconds, formatTzIso } from './transforms.js';

const Limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 100 }));
const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const UnixMs = Type.Integer({ minimum: 0 });

interface RecordRow {
  id: RecordId;
  updatedAt: number;
  payloadVersion: number;
  payload: unknown;
}

function tzIso(resolver: TimezoneResolver, utcMs: number): string | null {
  const row = resolver.resolveAt(utcMs);
  if (!row) return null;
  return formatTzIso(utcMs, row.utcOffsetMinutes);
}

function applyLimit(n: number | undefined): number {
  if (n === undefined) return 100;
  return Math.min(Math.max(1, n), 500);
}

function numberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * SQL fragment extracting a key from a record's JSON `payload`.
 *
 * The JSON path is inlined as a SQL *literal* (via `sql.raw`), not a bound
 * parameter: SQLite can only match an expression against the migration's
 * `json_extract(...)` indexes when the path is literal — a bound-param path
 * forces a full scan. Inlining is safe because `key` is restricted to
 * `[A-Za-z0-9_]` (the guard below), so it can never carry quotes or path
 * traversal; callers pass either a hardcoded constant or a validated filter key.
 */
function jx(key: string): SQL {
  if (!/^[A-Za-z0-9_]+$/.test(key)) {
    throw new Error(`invalid json key: ${key}`);
  }
  return sql`json_extract(${records.payload}, ${sql.raw(`'$.${key}'`)})`;
}

/** `collection = ?` plus any extra (defined) conditions, AND-ed together. */
function scoped(collection: string, ...parts: (SQL | undefined)[]): SQL {
  const defined = parts.filter((p): p is SQL => p !== undefined);
  return and(eq(records.collection, collection), ...defined) as SQL;
}

/** Base select that deliberately omits the heavy `attachment` column. */
function selectRecords(db: Db) {
  return db
    .select({
      id: records.id,
      updatedAt: records.updatedAt,
      payloadVersion: records.payloadVersion,
      payload: records.payload,
    })
    .from(records);
}

/**
 * Flatten a record to a friendly, mostly-flat shape: the envelope `id` plus the
 * domain `payload` lifted to the top level (close to the old per-column rows).
 */
function flatten(r: RecordRow): Record<string, unknown> {
  const p = (r.payload as Record<string, unknown>) ?? {};
  return { id: r.id, ...p };
}

export function buildTools(
  db: Db,
  tz: TimezoneResolver,
  preferences: PreferencesResolver,
): ToolDefinition[] {
  return [
    {
      name: 'query_collection',
      description:
        'Generic schemaless query over any synced collection. Filters compare JSON payload keys; returns the matching records (payload fields lifted to the top level). Use the specialized list_* tools when you want timezone/duration decoration.',
      inputSchema: Type.Object(
        {
          collection: Type.Union(COLLECTIONS.map((c) => Type.Literal(c))),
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
      async handler(args: {
        collection: string;
        filters?: { key: string; op: string; value: string | number }[];
        limit?: number;
      }) {
        // `value` is bound as-is; comparison follows SQLite affinity, so a
        // numeric filter should pass a JS number (e.g. `5`) and a textual one a
        // string (e.g. `"2024-05-19"`) — mixing them risks lexical comparison.
        const parts = (args.filters ?? []).map((f) => {
          const col = jx(f.key);
          switch (f.op) {
            case 'gt':
              return sql`${col} > ${f.value}`;
            case 'gte':
              return sql`${col} >= ${f.value}`;
            case 'lt':
              return sql`${col} < ${f.value}`;
            case 'lte':
              return sql`${col} <= ${f.value}`;
            default:
              return sql`${col} = ${f.value}`;
          }
        });
        const rows = await selectRecords(db)
          .where(scoped(args.collection, ...parts))
          .limit(applyLimit(args.limit));
        return { rows: rows.map(flatten) };
      },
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
      async handler(args: { since?: number; until?: number; limit?: number }) {
        const ef = jx('effectiveFrom');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'user_timezones',
              args.since !== undefined ? sql`${ef} >= ${args.since}` : undefined,
              args.until !== undefined ? sql`${ef} <= ${args.until}` : undefined,
            ),
          )
          .orderBy(sql`${ef} desc`)
          .limit(applyLimit(args.limit));
        return { rows: rows.map(flatten) };
      },
    },

    {
      name: 'get_user_profile',
      description:
        'Return the singleton user profile record, or null if none has been synced. Includes the raw display-preference fields; use get_user_preferences for the normalized view.',
      inputSchema: Type.Object({}, { additionalProperties: false }),
      async handler() {
        const rows = await selectRecords(db).where(scoped('user_profile')).limit(1);
        return { profile: rows[0] ? flatten(rows[0]) : null };
      },
    },

    {
      name: 'get_user_preferences',
      description:
        "The user's display preferences — units to convert to, app language, week start, and how (or whether) composite scores may be shown — plus the guidance text derived from them. These are also attached to every tool result; call this to re-read them after the user changes a setting mid-session.",
      inputSchema: Type.Object({}, { additionalProperties: false }),
      async handler() {
        const prefs = await preferences.load();
        return {
          // `rawUnits` is deliberately omitted: `'default'` is only meaningful
          // to the device that wrote it, and `units` already holds the resolved
          // value. Callers wanting the literal choice can read the profile.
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
        };
      },
    },

    {
      name: 'list_daily_metrics',
      description:
        'List daily metrics with a `valueType` annotation inferred from the metric key (e.g. sleep_optimum_s → seconds).',
      inputSchema: Type.Object(
        {
          isoDateFrom: Type.Optional(IsoDate),
          isoDateTo: Type.Optional(IsoDate),
          metricKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      async handler(args: {
        isoDateFrom?: string;
        isoDateTo?: string;
        metricKey?: string;
        limit?: number;
      }) {
        const isoDate = jx('isoDate');
        const metricKey = jx('metricKey');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'daily_metrics',
              args.isoDateFrom ? sql`${isoDate} >= ${args.isoDateFrom}` : undefined,
              args.isoDateTo ? sql`${isoDate} <= ${args.isoDateTo}` : undefined,
              args.metricKey ? sql`${metricKey} = ${args.metricKey}` : undefined,
            ),
          )
          .orderBy(sql`${isoDate} desc`, sql`${metricKey} asc`)
          .limit(applyLimit(args.limit));
        return {
          rows: rows.map((r) => {
            const f = flatten(r);
            return { ...f, valueType: inferValueType(String(f.metricKey ?? '')) };
          }),
        };
      },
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
      async handler(args: {
        weekStartFrom?: string;
        weekStartTo?: string;
        metricKey?: string;
        limit?: number;
      }) {
        const weekStart = jx('weekStartIsoDate');
        const metricKey = jx('metricKey');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'weekly_metrics',
              args.weekStartFrom ? sql`${weekStart} >= ${args.weekStartFrom}` : undefined,
              args.weekStartTo ? sql`${weekStart} <= ${args.weekStartTo}` : undefined,
              args.metricKey ? sql`${metricKey} = ${args.metricKey}` : undefined,
            ),
          )
          .orderBy(sql`${weekStart} desc`, sql`${metricKey} asc`)
          .limit(applyLimit(args.limit));
        return {
          rows: rows.map((r) => {
            const f = flatten(r);
            return { ...f, valueType: inferValueType(String(f.metricKey ?? '')) };
          }),
        };
      },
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
      async handler(args: { isoDateFrom?: string; isoDateTo?: string; limit?: number }) {
        await tz.reload();
        const isoDate = jx('isoDate');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'daily_stress_burden',
              args.isoDateFrom ? sql`${isoDate} >= ${args.isoDateFrom}` : undefined,
              args.isoDateTo ? sql`${isoDate} <= ${args.isoDateTo}` : undefined,
            ),
          )
          .orderBy(sql`${isoDate} desc`)
          .limit(applyLimit(args.limit));
        return {
          rows: rows.map((r) => {
            const f = flatten(r);
            const peak = numberOrNull(f.peakScoreUtc);
            return { ...f, peakScoreTz: peak !== null ? tzIso(tz, peak) : null };
          }),
        };
      },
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
      async handler(args: {
        fromUtcMs?: number;
        toUtcMs?: number;
        deviceId?: number | string;
        cursor?: number;
        limit?: number;
      }) {
        await tz.reload();
        const lim = applyLimit(args.limit);
        const msu = jx('minuteStartUtc');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'heart_rate_minute',
              args.fromUtcMs !== undefined ? sql`${msu} >= ${args.fromUtcMs}` : undefined,
              args.toUtcMs !== undefined ? sql`${msu} <= ${args.toUtcMs}` : undefined,
              args.deviceId !== undefined ? sql`${jx('deviceId')} = ${args.deviceId}` : undefined,
              args.cursor !== undefined ? sql`${msu} > ${args.cursor}` : undefined,
            ),
          )
          .orderBy(sql`${msu} asc`)
          .limit(lim);
        const decorated = rows.map((r) => {
          const f = flatten(r);
          const m = numberOrNull(f.minuteStartUtc);
          return { ...f, minuteStartTz: m !== null ? tzIso(tz, m) : null };
        });
        const last = rows[rows.length - 1];
        const lastMinute = last
          ? numberOrNull((last.payload as Record<string, unknown> | null)?.minuteStartUtc)
          : null;
        const nextCursor = rows.length === lim ? lastMinute : null;
        return { rows: decorated, nextCursor };
      },
    },

    {
      name: 'list_sleep_sessions',
      description:
        'List sleep sessions with timezone-aware timestamps (sleepOnsetTz, wakeTimeTz, cycle startTz/endTz) and human-readable durations (wasoR, restorativeSleepR, sleepDeficitR as hh:mm:ss).',
      inputSchema: Type.Object(
        {
          isoDateFrom: Type.Optional(IsoDate),
          isoDateTo: Type.Optional(IsoDate),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      async handler(args: { isoDateFrom?: string; isoDateTo?: string; limit?: number }) {
        await tz.reload();
        const isoDate = jx('isoDate');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'sleep_sessions',
              args.isoDateFrom ? sql`${isoDate} >= ${args.isoDateFrom}` : undefined,
              args.isoDateTo ? sql`${isoDate} <= ${args.isoDateTo}` : undefined,
            ),
          )
          .orderBy(sql`${isoDate} desc`)
          .limit(applyLimit(args.limit));
        return { rows: rows.map((r) => decorateSleepSession(r, tz)) };
      },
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
      async handler(args: { effectiveFromDate?: string; limit?: number }) {
        const eff = jx('effectiveFromIsoDate');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'hr_zone_history',
              args.effectiveFromDate ? sql`${eff} >= ${args.effectiveFromDate}` : undefined,
            ),
          )
          .orderBy(sql`${eff} desc`)
          .limit(applyLimit(args.limit));
        return { rows: rows.map(flatten) };
      },
    },

    {
      name: 'list_activities',
      description:
        'List activities (summary only — heart-rate samples are omitted; use get_activity for those). Ordered by start time descending.',
      inputSchema: Type.Object(
        {
          startedFromUtcMs: Type.Optional(UnixMs),
          startedToUtcMs: Type.Optional(UnixMs),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      async handler(args: { startedFromUtcMs?: number; startedToUtcMs?: number; limit?: number }) {
        const started = jx('startedAtUtc');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'activities',
              args.startedFromUtcMs !== undefined
                ? sql`${started} >= ${args.startedFromUtcMs}`
                : undefined,
              args.startedToUtcMs !== undefined
                ? sql`${started} <= ${args.startedToUtcMs}`
                : undefined,
            ),
          )
          .orderBy(sql`${started} desc`)
          .limit(applyLimit(args.limit));
        return { rows: rows.map(flatten) };
      },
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
      async handler(args: {
        isoDateFrom?: string;
        isoDateTo?: string;
        definitionId?: string;
        limit?: number;
      }) {
        await tz.reload();
        // Indexed once per call rather than scanned once per row: the answer is
        // the same for every row, but a 500-row page against a user with a long
        // definition list paid the linear `.find()` 500 times over. The index
        // also hands back the whole definition instead of just its label, which
        // is what lets the metadata map below be filled as the rows are mapped.
        const definitionIndex = createLogDefinitionIndex(await loadLogDefinitions(db));
        const isoDate = jx('isoDate');
        const recordedAt = jx('recordedAt');
        const rows = await selectRecords(db)
          .where(
            scoped(
              'log_entries',
              args.isoDateFrom ? sql`${isoDate} >= ${args.isoDateFrom}` : undefined,
              args.isoDateTo ? sql`${isoDate} <= ${args.isoDateTo}` : undefined,
              args.definitionId ? sql`${jx('definitionId')} = ${args.definitionId}` : undefined,
            ),
          )
          .orderBy(sql`${isoDate} desc`, sql`${recordedAt} desc`)
          .limit(applyLimit(args.limit));

        // Field metadata is returned once, keyed by definition id, instead of
        // being copied onto every row. A 100-row page naming a single definition
        // used to serialise that definition's fields — select options included —
        // 100 times over, and the MCP server emits every result through both the
        // textual and the structured surface, so the duplication was paid for
        // twice on the way out. To an LLM client that is pure token cost buying
        // nothing: the second copy says exactly what the first one said.
        //
        // Filled while mapping the rows, so it carries only what the returned
        // page actually references and only what this server holds at all.
        // Dumping the whole profile instead would trade one kind of waste for
        // another — a user who tracks forty things and asks about one day has no
        // use for the thirty-nine they did not log.
        // Built as a Map and converted once, never by assigning into an object
        // literal. The key is a `definitionId` straight off an untrusted payload,
        // and `object[id] = …` with an id of `__proto__` hits the prototype setter
        // instead of creating a property: the metadata vanishes from the response
        // and the object it was meant to land in has its prototype rewritten.
        // `Object.fromEntries` defines an own property, so a hostile id travels as
        // ordinary data and survives `JSON.parse` on the client the same way.
        const definitions = new Map<string, Pick<LogDefinitionRead, 'label' | 'fields'>>();

        const decorated = rows.flatMap((r) => {
          const entry = readLogEntry(r.payload);
          // A row the narrowing rejected is dropped rather than emitted. It has
          // no identity to present: without a `definitionId` it names nothing,
          // and without a day-shaped `isoDate` it belongs to no day, so it can
          // be neither attributed nor ordered. Emitting it anyway would be worse
          // than useless — `flatten` lifts the RAW payload, so the row would
          // carry the very `2026-9-1` the shape check rejected and hand it to a
          // reader as a genuine day, which is the one thing that check exists to
          // stop. Dropping is what that `null` already means.
          //
          // The drop happens after `LIMIT`, so a corrupt row leaves the page one
          // row short instead of back-filled from the row behind it. That is the
          // right trade for a corruption path nobody should ever reach: topping
          // the page back up would cost every healthy call a second query, all to
          // rescue a row that should not exist.
          if (entry === null) return [];

          const definition = definitionIndex.get(entry.definitionId);
          if (definition) {
            // `fields` can still be null in here, on its own account, for an
            // override that inherits the catalog's fields. So a present entry
            // with `fields: null` and an absent entry say the same thing to a
            // reader — "this server cannot tell you the unit" — and neither one
            // ever means "this field has no unit".
            definitions.set(entry.definitionId, {
              label: definition.label,
              fields: definition.fields,
            });
          }

          // `...flat` survives the filter deliberately: `flatten` lifts payload
          // keys this build does not know about, and the payload schema is open
          // on purpose, so a field a newer app adds reaches the reader without a
          // server release. `entry` is the gate on the row, never its rebuild.
          return [
            {
              ...flatten(r),
              // Every field the narrowing understands is re-stated from `entry`,
              // so a value it rejected cannot reappear underneath it. `flatten`
              // lifts the payload verbatim, so without this a `recordedAt` of
              // "yesterday" would ride out as that string while `recordedAtTz`
              // reported null beside it — the row contradicting its own
              // decoration. Only the keys this build has no name for are left as
              // they were stored.
              definitionId: entry.definitionId,
              isoDate: entry.isoDate,
              recordedAt: entry.recordedAt,
              values: entry.values,
              source: entry.source,
              createdAt: entry.createdAt,
              updatedAt: entry.updatedAt,
              recordedAtTz: entry.recordedAt !== null ? tzIso(tz, entry.recordedAt) : null,
              // The label stays inline even though `definitions` carries it too:
              // it is one short string, and it is what lets a row answer "what
              // did I log" on its own, which is what most pages are read for.
              // Null for an untouched catalog entry, and that is the normal case
              // rather than a miss — nothing about such a definition is user
              // data, so nothing about it was ever projected onto the profile.
              definitionLabel: definition?.label ?? null,
            },
          ];
        });

        return { rows: decorated, definitions: Object.fromEntries(definitions) };
      },
    },

    {
      name: 'get_activity',
      description:
        'Return a single activity by id (an integer or a string id, as listed), including its heart-rate samples (the `attachment`).',
      inputSchema: Type.Object({ id: RecordId }, { additionalProperties: false }),
      async handler(args: { id: RecordId }) {
        const rows = await db
          .select({
            id: records.id,
            updatedAt: records.updatedAt,
            payloadVersion: records.payloadVersion,
            payload: records.payload,
            attachment: records.attachment,
          })
          .from(records)
          .where(and(eq(records.collection, 'activities'), eq(records.id, args.id)))
          .limit(1);
        const row = rows[0];
        if (!row) return { activity: null };
        return { activity: { ...flatten(row), attachment: row.attachment ?? null } };
      },
    },
  ];
}

/**
 * Read the user's authored Daily Log definitions off the singleton `user_profile`
 * record. Uncached for the same reason as `createPreferencesResolver`: one indexed
 * row read per call is cheap, and a cache built once at boot would never see a
 * definition the user renamed afterwards.
 *
 * Only user-authored definitions are ever projected onto the profile, so a lookup
 * that misses is the normal case for a shipped catalog slug, not an error.
 */
async function loadLogDefinitions(db: Db): Promise<UserLogDefinitions> {
  const rows = await db
    .select({ payload: records.payload })
    .from(records)
    .where(eq(records.collection, 'user_profile'))
    .limit(1);
  return readLogDefinitions(rows[0]?.payload);
}

/**
 * Decorate a sleep session record with timezone-aware timestamps and
 * human-readable duration strings. The mobile schema deliberately stores the
 * domain shape as opaque JSON, so we narrow defensively per field.
 */
function decorateSleepSession(row: RecordRow, tz: TimezoneResolver): Record<string, unknown> {
  const payload = (row.payload as Record<string, unknown>) ?? {};
  const decoratedPayload: Record<string, unknown> = { ...payload };

  const sleepOnsetS = numberOrNull(payload.sleepOnsetS);
  const wakeTimeS = numberOrNull(payload.wakeTimeS);
  const wasoS = numberOrNull(payload.wasoS);
  const restorativeSleepS = numberOrNull(payload.restorativeSleepS);
  const sleepDeficitS = numberOrNull(payload.sleepDeficitS);

  if (sleepOnsetS !== null) decoratedPayload.sleepOnsetTz = tzIso(tz, sleepOnsetS * 1000);
  if (wakeTimeS !== null) decoratedPayload.wakeTimeTz = tzIso(tz, wakeTimeS * 1000);
  if (wasoS !== null) decoratedPayload.wasoR = formatHmsFromSeconds(wasoS);
  if (restorativeSleepS !== null)
    decoratedPayload.restorativeSleepR = formatHmsFromSeconds(restorativeSleepS);
  if (sleepDeficitS !== null) decoratedPayload.sleepDeficitR = formatHmsFromSeconds(sleepDeficitS);

  const cycles = Array.isArray(payload.cycles) ? payload.cycles : [];
  decoratedPayload.cycles = cycles.map((c) => {
    if (!c || typeof c !== 'object') return c;
    const cycle = c as Record<string, unknown>;
    const startS = numberOrNull(cycle.startS);
    const endS = numberOrNull(cycle.endS);
    return {
      ...cycle,
      ...(startS !== null ? { startTz: tzIso(tz, startS * 1000) } : {}),
      ...(endS !== null ? { endTz: tzIso(tz, endS * 1000) } : {}),
    };
  });

  return { id: row.id, updatedAt: row.updatedAt, payload: decoratedPayload };
}
