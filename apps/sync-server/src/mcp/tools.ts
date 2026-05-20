import { Type } from '@sinclair/typebox';
import { and, asc, desc, eq, gt, gte, lte, type SQL } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import {
  dailyMetrics,
  dailyStressBurden,
  heartRateMinute,
  hrZoneHistory,
  sleepSessions,
  userProfile,
  userTimezones,
  weeklyMetrics,
} from '../db/schema.js';
import { inferValueType } from './metric-types.js';
import type { ToolDefinition } from './server.js';
import type { TimezoneResolver } from './timezones.js';
import { formatHmsFromSeconds, formatTzIso } from './transforms.js';

const Limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 100 }));
const IsoDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const UnixMs = Type.Integer({ minimum: 0 });

function tzIso(resolver: TimezoneResolver, utcMs: number): string | null {
  const row = resolver.resolveAt(utcMs);
  if (!row) return null;
  return formatTzIso(utcMs, row.utcOffsetMinutes);
}

function applyLimit(n: number | undefined): number {
  if (n === undefined) return 100;
  return Math.min(Math.max(1, n), 500);
}

function and$(...parts: (SQL | undefined)[]): SQL | undefined {
  const filtered = parts.filter((p): p is SQL => p !== undefined);
  if (filtered.length === 0) return undefined;
  if (filtered.length === 1) return filtered[0];
  return and(...filtered);
}

export function buildTools(db: Db, tz: TimezoneResolver): ToolDefinition[] {
  return [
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
        await tz.reload();
        const where = and$(
          args.since !== undefined ? gte(userTimezones.effectiveFrom, args.since) : undefined,
          args.until !== undefined ? lte(userTimezones.effectiveFrom, args.until) : undefined,
        );
        const q = db.select().from(userTimezones).limit(applyLimit(args.limit));
        const rows = where
          ? await q.where(where).orderBy(desc(userTimezones.effectiveFrom))
          : await q.orderBy(desc(userTimezones.effectiveFrom));
        return { rows };
      },
    },

    {
      name: 'get_user_profile',
      description: 'Return the singleton user profile row, or null if none has been synced.',
      inputSchema: Type.Object({}, { additionalProperties: false }),
      async handler() {
        const rows = await db.select().from(userProfile).where(eq(userProfile.id, 1)).limit(1);
        return { profile: rows[0] ?? null };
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
        const where = and$(
          args.isoDateFrom ? gte(dailyMetrics.isoDate, args.isoDateFrom) : undefined,
          args.isoDateTo ? lte(dailyMetrics.isoDate, args.isoDateTo) : undefined,
          args.metricKey ? eq(dailyMetrics.metricKey, args.metricKey) : undefined,
        );
        const q = db
          .select()
          .from(dailyMetrics)
          .orderBy(desc(dailyMetrics.isoDate), asc(dailyMetrics.metricKey))
          .limit(applyLimit(args.limit));
        const rows = where ? await q.where(where) : await q;
        return {
          rows: rows.map((r) => ({ ...r, valueType: inferValueType(r.metricKey) })),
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
        const where = and$(
          args.weekStartFrom ? gte(weeklyMetrics.weekStartIsoDate, args.weekStartFrom) : undefined,
          args.weekStartTo ? lte(weeklyMetrics.weekStartIsoDate, args.weekStartTo) : undefined,
          args.metricKey ? eq(weeklyMetrics.metricKey, args.metricKey) : undefined,
        );
        const q = db
          .select()
          .from(weeklyMetrics)
          .orderBy(desc(weeklyMetrics.weekStartIsoDate), asc(weeklyMetrics.metricKey))
          .limit(applyLimit(args.limit));
        const rows = where ? await q.where(where) : await q;
        return {
          rows: rows.map((r) => ({ ...r, valueType: inferValueType(r.metricKey) })),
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
        const where = and$(
          args.isoDateFrom ? gte(dailyStressBurden.isoDate, args.isoDateFrom) : undefined,
          args.isoDateTo ? lte(dailyStressBurden.isoDate, args.isoDateTo) : undefined,
        );
        const q = db
          .select()
          .from(dailyStressBurden)
          .orderBy(desc(dailyStressBurden.isoDate))
          .limit(applyLimit(args.limit));
        const rows = where ? await q.where(where) : await q;
        return {
          rows: rows.map((r) => ({ ...r, peakScoreTz: tzIso(tz, r.peakScoreUtc) })),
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
          deviceId: Type.Optional(Type.Integer()),
          cursor: Type.Optional(UnixMs),
          limit: Limit,
        },
        { additionalProperties: false },
      ),
      async handler(args: {
        fromUtcMs?: number;
        toUtcMs?: number;
        deviceId?: number;
        cursor?: number;
        limit?: number;
      }) {
        await tz.reload();
        const lim = applyLimit(args.limit);
        const where = and$(
          args.fromUtcMs !== undefined
            ? gte(heartRateMinute.minuteStartUtc, args.fromUtcMs)
            : undefined,
          args.toUtcMs !== undefined
            ? lte(heartRateMinute.minuteStartUtc, args.toUtcMs)
            : undefined,
          args.deviceId !== undefined ? eq(heartRateMinute.deviceId, args.deviceId) : undefined,
          args.cursor !== undefined ? gt(heartRateMinute.minuteStartUtc, args.cursor) : undefined,
        );
        const q = db
          .select()
          .from(heartRateMinute)
          .orderBy(asc(heartRateMinute.minuteStartUtc))
          .limit(lim);
        const rows = where ? await q.where(where) : await q;
        const decorated = rows.map((r) => ({ ...r, minuteStartTz: tzIso(tz, r.minuteStartUtc) }));
        const last = rows[rows.length - 1];
        const nextCursor = rows.length === lim && last ? last.minuteStartUtc : null;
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
        const where = and$(
          args.isoDateFrom ? gte(sleepSessions.isoDate, args.isoDateFrom) : undefined,
          args.isoDateTo ? lte(sleepSessions.isoDate, args.isoDateTo) : undefined,
        );
        const q = db
          .select()
          .from(sleepSessions)
          .orderBy(desc(sleepSessions.isoDate))
          .limit(applyLimit(args.limit));
        const rows = where ? await q.where(where) : await q;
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
        const where = args.effectiveFromDate
          ? gte(hrZoneHistory.effectiveFromIsoDate, args.effectiveFromDate)
          : undefined;
        const q = db
          .select()
          .from(hrZoneHistory)
          .orderBy(desc(hrZoneHistory.effectiveFromIsoDate))
          .limit(applyLimit(args.limit));
        const rows = where ? await q.where(where) : await q;
        return { rows };
      },
    },
  ];
}

/**
 * Decorate a sleep session row with timezone-aware timestamps and
 * human-readable duration strings. The mobile schema deliberately stores the
 * domain shape as opaque JSON, so we narrow defensively per field.
 */
function decorateSleepSession(
  row: typeof sleepSessions.$inferSelect,
  tz: TimezoneResolver,
): Record<string, unknown> {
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

  return { ...row, payload: decoratedPayload };
}

function numberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
