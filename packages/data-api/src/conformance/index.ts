import assert from 'node:assert/strict';

import type { RecordId, RecordWrite, SharingManifest } from '@zykeco/sync-protocol';

import type { Scope } from '../scopes.js';
import { verifyWebhook } from '../webhooks/signing.js';

/**
 * The data API conformance suite. Both servers run it in their own CI against
 * their real write path, so the two cannot drift: what one server answers, the
 * other answers too.
 *
 * Framework-neutral: pass your runner's `describe` and `it` (node:test,
 * Vitest, …). Assertions throw `node:assert` errors.
 *
 * Harness changes for data sharing (0.23):
 *
 * - `token(scopes)` must also issue group scopes (`data:read:sleep`): the
 *   sharing cases mint credentials with exactly the scopes they name.
 * - `setSharing(manifest)` is new and required: it changes the user's sharing
 *   policy through the server's real path (policy, drain, `enforceSharing` on
 *   the store, the webhook purge) and answers once all of it is applied. The
 *   data routes' `sharingOf` must answer that manifest from then on.
 * - `mcp(scopes, tool, args)` is new and optional: calls one MCP tool as a
 *   connection granted `scopes` (under the stored manifest) and answers the
 *   tool's result object, or throws for a tool error. Without it the MCP
 *   checks of the sharing cases are skipped.
 */
export interface ConformanceTestApi {
  describe: (name: string, fn: () => void) => unknown;
  it: (name: string, fn: () => Promise<void>) => unknown;
}

/** A fresh, empty server for one test case, driven through its real write path. */
export interface ConformanceHarness {
  /** A request to the server (`app.request` of a Hono app works). */
  request: (path: string, init?: RequestInit) => Promise<Response>;
  /**
   * A bearer token holding exactly these scopes, or null when the server
   * cannot issue one (those cases are skipped).
   */
  token: (scopes: readonly Scope[]) => string | null | Promise<string | null>;
  /** Writes records as the sync push does (last write wins on `updatedAt`). */
  push: (collection: string, records: RecordWrite[]) => Promise<void>;
  /** Deletes records as the sync delete does. */
  remove: (collection: string, ids: RecordId[]) => Promise<void>;
  /** Deletes all of the user's synced data as the sync wipe does. */
  wipe: () => Promise<void>;
  /** Prunes the change feed tombstones deleted before `cutoffMs`. */
  pruneTombstones: (cutoffMs: number) => Promise<void>;
  /**
   * Changes the user's sharing policy as the server's policy route does:
   * stores the manifest (reads use it at once), drains webhook dispatch and
   * sends, enforces it on the store (`enforceSharing`) and purges the webhook
   * copies; answers once everything is applied. Each call is a new revision.
   */
  setSharing: (manifest: SharingManifest) => Promise<void>;
  /**
   * Calls one MCP tool as a connection granted `scopes`, under the stored
   * sharing manifest, and answers the tool's result object (the reader's
   * `result`, without the server's `userPreferences`); rejects for a tool
   * error. Absent: the MCP checks are skipped.
   */
  mcp?: (scopes: readonly Scope[], tool: string, args: Record<string, unknown>) => Promise<unknown>;
  /** The server's webhooks, driven deterministically; absent: the webhook cases are skipped. */
  webhooks?: ConformanceWebhooks;
  close: () => Promise<void>;
}

/**
 * A server's webhooks under test: its transport captured, its clock and its
 * dispatcher driven by the suite. `push`, `remove` and `wipe` must take the
 * server's real path, including the send gate and the wipe purge.
 */
export interface ConformanceWebhooks {
  /** `api`: endpoints are created through `/v1/webhooks`; `environment`: through {@link configure}. */
  managedBy: 'api' | 'environment';
  /**
   * For `environment`: configures an endpoint as the server's environment
   * would (and restarts what it must) and answers its id.
   */
  configure?: (endpoint: ConformanceEndpointConfig) => Promise<string>;
  /** Every request the server sent to an endpoint, in order. */
  sent: () => readonly ConformanceSentRequest[];
  /** The status the endpoints answer with from now on (default 200). */
  respondWith: (status: number) => void;
  /** One dispatch and send round, as the server's timer runs it. */
  tick: () => Promise<void>;
  /** Moves the server's clock forward. */
  advance: (ms: number) => void;
}

export interface ConformanceEndpointConfig {
  url: string;
  secret: string;
  includeRecords?: boolean;
  collections?: string[];
  events?: string[];
}

export interface ConformanceSentRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export type MakeHarness = () => Promise<ConformanceHarness>;

interface Session {
  h: ConformanceHarness;
  read: string;
  get: (path: string, token?: string | null) => Promise<Response>;
  json: (path: string) => Promise<Record<string, unknown>>;
}

const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const rec = (
  id: RecordId,
  payload: Record<string, unknown>,
  updatedAt = T0,
  attachment?: unknown,
): RecordWrite =>
  ({
    id,
    updatedAt,
    payloadVersion: 7,
    payload,
    ...(attachment === undefined ? {} : { attachment }),
  }) as RecordWrite;

const metric = (metricKey: string, isoDate: string, value: number, updatedAt = T0) =>
  rec(
    `${metricKey}:${isoDate}`,
    { isoDate, metricKey, value, createdAt: updatedAt, updatedAt },
    updatedAt,
  );

async function session(make: MakeHarness): Promise<Session> {
  const h = await make();
  const read = await h.token(['data:read']);
  if (!read) throw new Error('the harness must issue a data:read token');
  const get = (path: string, token: string | null = read) =>
    h.request(path, token ? { headers: { authorization: `Bearer ${token}` } } : {});
  return {
    h,
    read,
    get,
    async json(path) {
      const res = await get(path);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 200, `${path}: ${JSON.stringify(body)}`);
      return body;
    },
  };
}

async function expectError(res: Response, status: number, code: string): Promise<void> {
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, status, JSON.stringify(body));
  assert.equal(body.code, code);
  assert.equal(typeof body.message, 'string');
}

const ids = (body: Record<string, unknown>) =>
  (body.data as Record<string, unknown>[]).map((r) => r.id);

/** Every page of a list, following `nextCursor`. */
async function walk(s: Session, path: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const sep = path.includes('?') ? '&' : '?';
    const body = await s.json(
      cursor === null ? path : `${path}${sep}cursor=${encodeURIComponent(cursor)}`,
    );
    out.push(...(body.data as Record<string, unknown>[]));
    cursor = body.nextCursor as string | null;
    if (cursor === null) return out;
  }
  throw new Error('pagination did not end');
}

async function feed(
  s: Session,
  cursor: string | null,
  query = '',
): Promise<{ data: Record<string, unknown>[]; nextCursor: string; hasMore: boolean }> {
  const params = [query, cursor === null ? '' : `cursor=${encodeURIComponent(cursor)}`]
    .filter(Boolean)
    .join('&');
  return (await s.json(`/v1/data/changes${params ? `?${params}` : ''}`)) as never;
}

/** A webhook event as an endpoint receives it. */
interface SentEvent {
  type: string;
  data: {
    collection?: string;
    upserted?: unknown[];
    records?: unknown[];
    cursor?: { from: string; to: string };
  };
}

const HIDE_PROFILE = rec(1, { name: 'Ada', scoreDisplayMode: 'hide' });

/**
 * Registers the suite. Each case builds its own harness and closes it.
 */
export function runDataApiConformance(test: ConformanceTestApi, make: MakeHarness): void {
  const { describe, it } = test;
  const withSession = (fn: (s: Session) => Promise<void>) => async () => {
    const s = await session(make);
    try {
      await fn(s);
    } finally {
      await s.h.close();
    }
  };

  describe('data API conformance: access', () => {
    it(
      'answers 401 without a credential and 403 without data:read',
      withSession(async (s) => {
        await expectError(await s.get('/v1/data/daily-metrics', null), 401, 'unauthorized');
        await expectError(
          await s.get('/v1/data/daily-metrics', 'not-a-token'),
          401,
          'unauthorized',
        );
        const hooks = await s.h.token(['webhooks:read']);
        if (hooks) {
          await expectError(
            await s.get('/v1/data/daily-metrics', hooks),
            403,
            'insufficient_scope',
          );
        }
      }),
    );

    it(
      'tells the caller who it is',
      withSession(async (s) => {
        const body = await s.json('/v1/whoami');
        assert.ok(body.server === 'zyke-cloud' || body.server === 'self-hosted');
        assert.ok((body.scopes as string[]).includes('data:read'));
        await expectError(await s.get('/v1/whoami', null), 401, 'unauthorized');
      }),
    );

    it(
      'serves the OpenAPI document without a credential',
      withSession(async (s) => {
        const res = await s.get('/v1/openapi.json', null);
        assert.equal(res.status, 200);
        const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
        assert.equal(doc.openapi, '3.1.0');
        for (const path of [
          '/v1/data/daily-metrics',
          '/v1/data/activities/{id}',
          '/v1/data/changes',
          '/v1/data/records/{collection}',
          '/v1/whoami',
        ]) {
          assert.ok(doc.paths[path], `missing ${path}`);
        }
      }),
    );

    it(
      'answers unknown endpoints, parameters and bad values in the error shape',
      withSession(async (s) => {
        await expectError(await s.get('/v1/data/nope'), 404, 'not_found');
        await expectError(await s.get('/v1/data/daily-metrics?colour=red'), 400, 'bad_request');
        await expectError(await s.get('/v1/data/daily-metrics?limit=0'), 400, 'bad_request');
        await expectError(await s.get('/v1/data/daily-metrics?limit=1001'), 400, 'bad_request');
        await expectError(
          await s.get('/v1/data/daily-metrics?from=2026-13-01'),
          400,
          'bad_request',
        );
        await expectError(await s.get('/v1/data/daily-metrics?order=up'), 400, 'bad_request');
        await expectError(await s.get('/v1/data/daily-metrics?cursor=garbage'), 400, 'bad_request');
        const res = await s.get('/v1/data/daily-metrics');
        assert.equal(res.headers.get('cache-control'), 'no-store');
      }),
    );
  });

  describe('data API conformance: typed resources', () => {
    it(
      'lists daily metrics newest first with value types, ranges and metric filters',
      withSession(async (s) => {
        await s.h.push('daily_metrics', [
          metric('rhr', '2026-12-01', 52),
          metric('rhr', '2026-12-02', 51),
          metric('rhr', '2026-12-03', 50),
          metric('sleep_optimum_s', '2026-12-02', 28_800),
          metric('body_load_score', '2026-12-02', 40),
          metric('load_score', '2026-12-03', 45),
        ]);
        const all = await s.json('/v1/data/daily-metrics');
        assert.deepEqual(ids(all), [
          'rhr:2026-12-03',
          'load_score:2026-12-03',
          'sleep_optimum_s:2026-12-02',
          'rhr:2026-12-02',
          'body_load_score:2026-12-02',
          'rhr:2026-12-01',
        ]);
        assert.equal(all.nextCursor, null);
        const rows = all.data as Record<string, unknown>[];
        assert.equal(rows.find((r) => r.id === 'sleep_optimum_s:2026-12-02')?.valueType, 'seconds');
        // The legacy Load spelling is renamed and matched by the current name.
        assert.equal(
          rows.find((r) => r.id === 'body_load_score:2026-12-02')?.metricKey,
          'load_score',
        );
        // REST serves the stored value: only the MCP tools put scores on the app scale.
        assert.equal(rows.find((r) => r.id === 'body_load_score:2026-12-02')?.value, 40);
        const load = await s.json('/v1/data/daily-metrics?metric=load_score&order=asc');
        assert.deepEqual(ids(load), ['body_load_score:2026-12-02', 'load_score:2026-12-03']);
        const range = await s.json(
          '/v1/data/daily-metrics?from=2026-12-02&to=2026-12-02&metric=rhr,sleep_optimum_s',
        );
        assert.deepEqual(ids(range), ['sleep_optimum_s:2026-12-02', 'rhr:2026-12-02']);
      }),
    );

    it(
      'pages through a list in both directions without gaps or repeats',
      withSession(async (s) => {
        const days = Array.from({ length: 7 }, (_, i) => `2026-12-0${i + 1}`);
        await s.h.push(
          'daily_metrics',
          days.flatMap((d, i) => [metric('rhr', d, 50 + i), metric('hrv', d, 60 + i)]),
        );
        for (const order of ['asc', 'desc']) {
          const rows = await walk(s, `/v1/data/daily-metrics?limit=3&order=${order}`);
          assert.equal(rows.length, 14);
          assert.equal(new Set(rows.map((r) => r.id)).size, 14);
          const dates = rows.map((r) => r.isoDate as string);
          const sorted = [...dates].sort();
          assert.deepEqual(dates, order === 'asc' ? sorted : sorted.reverse());
        }
        const first = await s.json('/v1/data/daily-metrics?limit=3');
        const cursor = encodeURIComponent(first.nextCursor as string);
        await expectError(
          await s.get(`/v1/data/daily-metrics?limit=3&order=asc&cursor=${cursor}`),
          400,
          'bad_request',
        );
        await expectError(
          await s.get(`/v1/data/weekly-metrics?cursor=${cursor}`),
          400,
          'bad_request',
        );
      }),
    );

    it(
      'needs a heart rate window of at most 7 days and decorates minutes with the zone',
      withSession(async (s) => {
        await s.h.push('user_timezones', [
          rec(String(T0 - DAY), {
            timezone: 'Europe/Berlin',
            type: 'initial',
            utcOffsetMinutes: 60,
            effectiveFrom: T0 - DAY,
          }),
        ]);
        await s.h.push('heart_rate_minute', [
          rec(`dev:${T0}`, { minuteStartUtc: T0, bpmMean: 60, deviceId: 'dev' }),
          rec(`dev:${T0 + 60_000}`, { minuteStartUtc: T0 + 60_000, bpmMean: 61, deviceId: 'dev' }),
          rec(`other:${T0}`, { minuteStartUtc: T0, bpmMean: 70, deviceId: 'other' }),
        ]);
        await expectError(await s.get('/v1/data/heart-rate'), 400, 'bad_request');
        await expectError(
          await s.get(`/v1/data/heart-rate?from=${T0}&to=${T0 + 8 * DAY}`),
          400,
          'bad_request',
        );
        const body = await s.json(
          `/v1/data/heart-rate?from=2026-12-01T00:00:00Z&to=${T0 + HOUR}&deviceId=dev&order=asc`,
        );
        assert.deepEqual(ids(body), [`dev:${T0}`, `dev:${T0 + 60_000}`]);
        assert.equal(
          (body.data as Record<string, unknown>[])[0]!.minuteStartTz,
          '2026-12-01T01:00:00+01:00',
        );
        const exclusive = await s.json(`/v1/data/heart-rate?from=${T0}&to=${T0 + 60_000}`);
        assert.equal((exclusive.data as unknown[]).length, 2);
      }),
    );

    it(
      'lists SpO₂ readings by range, source and device, under the body group',
      withSession(async (s) => {
        await s.h.push('spo2_readings', [
          rec(`dev:${T0}`, {
            measuredAtUtc: T0,
            value: 97,
            source: 'automatic',
            deviceId: 'dev',
          }),
          rec('tapped', {
            measuredAtUtc: T0 + HOUR,
            value: 98,
            source: 'on_demand',
            deviceId: 'dev',
          }),
          rec(`other:${T0 + DAY}`, {
            measuredAtUtc: T0 + DAY,
            value: 95,
            source: 'automatic',
            deviceId: 'other',
          }),
        ]);
        const path = '/v1/data/spo2-readings';
        assert.deepEqual(ids(await s.json(path)), [`other:${T0 + DAY}`, 'tapped', `dev:${T0}`]);
        assert.deepEqual(ids(await s.json(`${path}?from=${T0}&to=${T0 + HOUR}`)), [`dev:${T0}`]);
        assert.deepEqual(ids(await s.json(`${path}?source=on_demand`)), ['tapped']);
        assert.deepEqual(ids(await s.json(`${path}?deviceId=other`)), [`other:${T0 + DAY}`]);
        await expectError(await s.get(`${path}?source=manual`), 400, 'bad_request');
        await s.h.setSharing({ v: 1, mode: 'custom', groups: ['sleep'] });
        await expectError(await s.get(path), 403, 'not_shared');
      }),
    );

    it(
      'presents activities flat, with samples and parsed JSON only on the single record',
      withSession(async (s) => {
        await s.h.push('activities', [
          rec(
            17,
            {
              type: 'running',
              startedAtUtc: T0,
              endedAtUtc: T0 + HOUR,
              hrZoneDistribution: '[10,20,30,0,0]',
              isLive: 0,
              draftDetected: 1,
            },
            T0,
            { heartRate: [{ offsetMs: 0, bpm: 120 }] },
          ),
          rec('8f1c', { type: 'cycling', startedAtUtc: T0 + DAY }),
        ]);
        const list = await s.json('/v1/data/activities');
        assert.deepEqual(ids(list), ['8f1c', 17]);
        const running = (list.data as Record<string, unknown>[])[1]!;
        assert.equal('attachment' in running, false);
        assert.deepEqual(running.hrZoneDistribution, [10, 20, 30, 0, 0]);
        assert.equal(running.isLive, false);
        assert.equal(running.draftDetected, true);
        const one = await s.json('/v1/data/activities/17');
        const data = one.data as Record<string, unknown>;
        assert.equal(data.id, 17);
        assert.deepEqual(data.attachment, { heartRate: [{ offsetMs: 0, bpm: 120 }] });
        const text = await s.json('/v1/data/activities/8f1c');
        assert.equal((text.data as Record<string, unknown>).attachment, null);
        await expectError(await s.get('/v1/data/activities/404'), 404, 'not_found');
      }),
    );

    it(
      'decorates sleep sessions and resolves log entries with their definitions',
      withSession(async (s) => {
        await s.h.push('sleep_sessions', [
          rec('night-1', {
            isoDate: '2026-12-01',
            type: 'night',
            sleepOnsetS: T0 / 1000,
            wakeTimeS: T0 / 1000 + 8 * 3600,
            wasoS: 1830,
            cycles: [{ startS: T0 / 1000, endS: T0 / 1000 + 600, stage: 'light' }],
            disturbances: [],
            isManual: 0,
          }),
        ]);
        const night = (await s.json('/v1/data/sleep-sessions/night-1')).data as Record<
          string,
          unknown
        >;
        assert.equal(night.wasoR, '00:30:30');
        assert.equal(night.isManual, false);
        assert.equal(night.sleepOnsetTz, null);

        const fields = [{ key: 'dose', kind: 'number', unit: 'mg' }];
        await s.h.push('user_profile', [
          rec(1, {
            name: 'Ada',
            customLogDefinitions: JSON.stringify([
              {
                id: 'usr_tea',
                source: 'user',
                label: 'Green tea',
                category: 'food',
                fields: JSON.stringify(fields),
              },
            ]),
          }),
        ]);
        await s.h.push('log_entries', [
          rec('e1', {
            definitionId: 'usr_tea',
            isoDate: '2026-12-01',
            recordedAt: T0,
            values: { dose: 200 },
          }),
          rec('e2', {
            definitionId: 'magnesium',
            isoDate: '2026-12-02',
            recordedAt: T0 + DAY,
            values: {},
          }),
          rec('e3', { definitionId: 'magnesium', isoDate: '2026-12-01', values: {} }),
          rec('broken', { isoDate: 'yesterday' }),
        ]);
        const plain = await s.json('/v1/data/log-entries');
        // An entry without `recordedAt` is kept and sorts first within its day.
        assert.deepEqual(ids(plain), ['e2', 'e1', 'e3']);
        const e3 = (plain.data as Record<string, unknown>[])[2]!;
        assert.equal(e3.recordedAt, null);
        assert.equal(e3.recordedAtTz, null);
        assert.equal('definitions' in plain, false);
        const withDefs = await s.json('/v1/data/log-entries?include=definitions');
        const defs = withDefs.definitions as Record<string, { label: string }>;
        assert.deepEqual(Object.keys(defs), ['usr_tea']);
        assert.equal(defs.usr_tea!.label, 'Green tea');
        const tea = (withDefs.data as Record<string, unknown>[]).find((r) => r.id === 'e1')!;
        assert.equal(tea.definitionLabel, 'Green tea');
      }),
    );

    it(
      'lists Assessment snapshots and metrics by week, with flags and anchors normalised',
      withSession(async (s) => {
        const week = (weekStartIsoDate: string, score: number | null, calibrating: unknown) =>
          rec(weekStartIsoDate, {
            weekStartIsoDate,
            score,
            band: score === null ? null : 'ahead',
            trendState: null,
            calibrating,
            algoVersion: 1,
          });
        await s.h.push('assessment_snapshots', [
          week('2026-11-23', 1.8, 1),
          week('2026-11-30', 2.1, 0),
          week('2026-12-07', null, false),
        ]);
        const anchors = { mLow: 5, zLow: 7, pLow: 8, pHigh: 9, zHigh: 10, mHigh: 11 };
        const row = (metricKey: string, weekStartIsoDate: string, a: unknown, stamp?: number) =>
          rec(`${metricKey}:${weekStartIsoDate}`, {
            weekStartIsoDate,
            metricKey,
            ...(stamp === undefined ? {} : { computedAtUtc: stamp }),
            domain: 'sleep',
            ratingLong: 1.2,
            anchors: a,
          });
        await s.h.push('assessment_metrics', [
          row('sleep_duration', '2026-11-30', anchors, T0),
          row('sleep_regularity', '2026-11-30', JSON.stringify(anchors), T0 - DAY),
          row('sleep_duration', '2026-12-07', anchors),
        ]);

        const snapshots = await s.json('/v1/data/assessments');
        assert.deepEqual(ids(snapshots), ['2026-12-07', '2026-11-30', '2026-11-23']);
        const rows = snapshots.data as Record<string, unknown>[];
        assert.equal(rows[0]!.score, null);
        assert.equal(rows[1]!.calibrating, false);
        assert.equal(rows[2]!.calibrating, true);
        const ranged = await s.json('/v1/data/assessments?from=2026-11-30&to=2026-11-30');
        assert.deepEqual(ids(ranged), ['2026-11-30']);

        const metrics = await s.json('/v1/data/assessment-metrics?from=2026-11-30&to=2026-11-30');
        assert.deepEqual(ids(metrics), [
          'sleep_regularity:2026-11-30',
          'sleep_duration:2026-11-30',
        ]);
        for (const m of metrics.data as Record<string, unknown>[]) {
          assert.deepEqual(m.anchors, anchors);
        }
        // Raw rows: every computation as stored, its stamp passed through for
        // the client to pair with a snapshot.
        assert.deepEqual(
          (metrics.data as Record<string, unknown>[]).map((m) => m.computedAtUtc),
          [T0 - DAY, T0],
        );
        const one = await s.json('/v1/data/assessment-metrics?metric=sleep_duration&order=asc');
        assert.deepEqual(ids(one), ['sleep_duration:2026-11-30', 'sleep_duration:2026-12-07']);
      }),
    );

    it(
      'answers Assessment anchors as an object or null, never as text, a scalar or an array',
      withSession(async (s) => {
        const weekStartIsoDate = '2026-12-07';
        const anchors = { mLow: 5, zLow: 7, pLow: 8, extra: 'kept' };
        const cases: [metricKey: string, anchors: unknown, expected: unknown][] = [
          ['object', anchors, anchors],
          ['text', JSON.stringify(anchors), anchors],
          ['malformed', '{"mLow": 5,', null],
          ['scalar_text', '42', null],
          ['array_text', '[1,2]', null],
          ['number', 42, null],
          ['array', [1, 2], null],
        ];
        await s.h.push(
          'assessment_metrics',
          cases.map(([metricKey, a]) =>
            rec(`${metricKey}:${weekStartIsoDate}`, { weekStartIsoDate, metricKey, anchors: a }),
          ),
        );
        const body = await s.json('/v1/data/assessment-metrics');
        const byKey = new Map(
          (body.data as Record<string, unknown>[]).map((m) => [m.metricKey, m.anchors]),
        );
        for (const [metricKey, , expected] of cases) {
          assert.deepEqual(byKey.get(metricKey), expected, metricKey);
        }
      }),
    );

    it(
      'answers profile, preferences and collection counts',
      withSession(async (s) => {
        assert.equal((await s.json('/v1/data/profile')).data, null);
        assert.equal(
          ((await s.json('/v1/data/preferences')).data as Record<string, unknown>).synced,
          false,
        );
        await s.h.push('user_profile', [
          rec(1, {
            name: 'Ada',
            unitsMeasurement: 'metric',
            prefMeasurement: 'metric',
            maxHeartRateManually: 1,
            pinnedMetrics: '["rhr","hrv"]',
          }),
        ]);
        await s.h.push('daily_metrics', [metric('rhr', '2026-12-01', 50)]);
        const profile = (await s.json('/v1/data/profile')).data as Record<string, unknown>;
        assert.equal(profile.name, 'Ada');
        assert.equal(profile.maxHeartRateManually, true);
        assert.deepEqual(profile.pinnedMetrics, ['rhr', 'hrv']);
        const prefs = (await s.json('/v1/data/preferences')).data as Record<string, unknown>;
        assert.equal(prefs.synced, true);
        assert.deepEqual(prefs.pinnedMetrics, ['rhr', 'hrv']);
        const collections = (await s.json('/v1/data/collections')).data as {
          name: string;
          count: number;
          path: string;
        }[];
        assert.equal(collections.length, 17);
        assert.deepEqual(
          collections.find((c) => c.name === 'daily_metrics'),
          {
            name: 'daily_metrics',
            count: 1,
            path: '/v1/data/daily-metrics',
          },
        );
        assert.equal(
          collections.find((c) => c.name === 'log_types')?.path,
          '/v1/data/records/log_types',
        );
      }),
    );
  });

  describe('data API conformance: hidden Ready Score', () => {
    it(
      'withholds the score and its baselines from every read path',
      withSession(async (s) => {
        await s.h.push('user_profile', [HIDE_PROFILE]);
        await s.h.push('daily_metrics', [
          metric('ready_score', '2026-12-01', 70),
          metric('ready_score_7d', '2026-12-01', 68),
          metric('ready_score', '2026-12-02', 72),
          metric('rhr', '2026-12-01', 50),
          metric('rhr', '2026-12-02', 49),
        ]);
        await s.h.remove('daily_metrics', ['ready_score:2026-12-02']);
        await s.h.push('weekly_metrics', [
          rec('ready_score:2026-11-30', {
            weekStartIsoDate: '2026-11-30',
            metricKey: 'ready_score',
            value: 69,
          }),
          rec('rhr:2026-11-30', { weekStartIsoDate: '2026-11-30', metricKey: 'rhr', value: 50 }),
        ]);

        const pages = await walk(s, '/v1/data/daily-metrics?limit=1');
        assert.deepEqual(
          pages.map((r) => r.id),
          ['rhr:2026-12-02', 'rhr:2026-12-01'],
        );
        assert.deepEqual(ids(await s.json('/v1/data/daily-metrics?metric=ready_score')), []);
        assert.deepEqual(ids(await s.json('/v1/data/records/daily_metrics')), [
          'rhr:2026-12-01',
          'rhr:2026-12-02',
        ]);
        await expectError(
          await s.get('/v1/data/records/daily_metrics/ready_score:2026-12-01'),
          404,
          'not_found',
        );
        assert.deepEqual(ids(await s.json('/v1/data/weekly-metrics')), ['rhr:2026-11-30']);
        assert.deepEqual(ids(await s.json('/v1/data/records/weekly_metrics')), ['rhr:2026-11-30']);
        for (const query of ['include=records', '']) {
          const changes = await feed(s, null, query);
          const changed = changes.data.map((c) => c.id);
          assert.deepEqual(
            changed,
            [1, 'rhr:2026-12-01', 'rhr:2026-12-02', 'rhr:2026-11-30'],
            `${query}: ${String(changed)}`,
          );
        }
        const collections = (await s.json('/v1/data/collections')).data as {
          name: string;
          count: number;
        }[];
        assert.equal(collections.find((c) => c.name === 'daily_metrics')?.count, 2);

        // The same data is visible once the user shows the score again.
        await s.h.push('user_profile', [
          rec(1, { name: 'Ada', scoreDisplayMode: 'numbers' }, T0 + 1),
        ]);
        assert.equal((await s.json('/v1/data/daily-metrics')).data instanceof Array, true);
        assert.equal(((await s.json('/v1/data/daily-metrics')).data as unknown[]).length, 4);
        assert.equal(((await s.json('/v1/data/weekly-metrics')).data as unknown[]).length, 2);
      }),
    );
  });

  describe('data API conformance: raw records', () => {
    it(
      'filters on payload keys, numbers as numbers and quoted values as text',
      withSession(async (s) => {
        await s.h.push('instant_metrics', [
          rec('a', { metricKey: 'weight', value: 70, recordedAtUtc: T0 }),
          rec('b', { metricKey: 'weight', value: 72, recordedAtUtc: T0 + DAY }),
          rec('c', { metricKey: 'body_fat', value: 0.2, recordedAtUtc: T0 + DAY }),
          rec('d', { metricKey: '5', value: 1, recordedAtUtc: T0 }),
        ]);
        const heavy = await s.json(
          '/v1/data/records/instant_metrics?filter=metricKey:eq:weight&filter=value:gt:71',
        );
        assert.deepEqual(ids(heavy), ['b']);
        const row = (heavy.data as Record<string, unknown>[])[0]!;
        assert.equal(row.collection, 'instant_metrics');
        assert.equal(row.payloadVersion, 7);
        assert.deepEqual(row.payload, { metricKey: 'weight', value: 72, recordedAtUtc: T0 + DAY });
        assert.deepEqual(
          ids(await s.json('/v1/data/records/instant_metrics?filter=metricKey:eq:"5"')),
          ['d'],
        );
        await expectError(await s.get('/v1/data/records/nope'), 404, 'not_found');
        await expectError(
          await s.get('/v1/data/records/instant_metrics?filter=value:like:7'),
          400,
          'bad_request',
        );
        await expectError(
          await s.get('/v1/data/records/instant_metrics?filter=a.b:eq:1'),
          400,
          'bad_request',
        );
        const nine = Array.from({ length: 9 }, () => 'filter=value:gt:0').join('&');
        await expectError(
          await s.get(`/v1/data/records/instant_metrics?${nine}`),
          400,
          'bad_request',
        );
        const one = (await s.json('/v1/data/records/instant_metrics/a')).data as Record<
          string,
          unknown
        >;
        assert.equal(one.attachment, null);
      }),
    );

    it(
      'compares numbers only with numbers, text only with text, and keeps commas in a value',
      withSession(async (s) => {
        await s.h.push('instant_metrics', [
          rec('n', { metricKey: 'weight', value: 72, note: 'a,b', recordedAtUtc: T0 }),
          rec('t', { metricKey: 'weight', value: '80', note: 'a', recordedAtUtc: T0 }),
          rec('x', { metricKey: 'weight', value: null, recordedAtUtc: T0 }),
        ]);
        // Text sorts after every number in SQLite: without the type guard the
        // text "80" would pass `value:gt:71`.
        assert.deepEqual(ids(await s.json('/v1/data/records/instant_metrics?filter=value:gt:71')), [
          'n',
        ]);
        assert.deepEqual(
          ids(await s.json('/v1/data/records/instant_metrics?filter=value:gt:"0"')),
          ['t'],
        );
        assert.deepEqual(ids(await s.json('/v1/data/records/instant_metrics?filter=note:eq:a,b')), [
          'n',
        ]);
        assert.deepEqual(
          ids(
            await s.json(
              `/v1/data/records/instant_metrics?filter=${encodeURIComponent('note:eq:a,b')}`,
            ),
          ),
          ['n'],
        );
      }),
    );
  });

  describe('data API conformance: change feed', () => {
    it(
      'reads every change in order and continues from the cursor',
      withSession(async (s) => {
        await s.h.push('daily_metrics', [
          metric('rhr', '2026-12-01', 50),
          metric('hrv', '2026-12-01', 60),
        ]);
        await s.h.push('activities', [rec('a1', { startedAtUtc: T0 })]);
        const first = await feed(s, null, 'limit=2');
        assert.equal(first.hasMore, true);
        assert.equal(first.data.length, 2);
        const rest = await feed(s, first.nextCursor);
        assert.equal(rest.hasMore, false);
        const all = [...first.data, ...rest.data];
        assert.deepEqual(
          all.map((c) => [c.collection, c.id, c.op]),
          [
            ['daily_metrics', 'rhr:2026-12-01', 'upsert'],
            ['daily_metrics', 'hrv:2026-12-01', 'upsert'],
            ['activities', 'a1', 'upsert'],
          ],
        );
        const seqs = all.map((c) => c.changeSeq as number);
        assert.deepEqual(
          seqs,
          [...seqs].sort((a, b) => a - b),
        );
        assert.equal('record' in all[0]!, false);
        const idle = await feed(s, rest.nextCursor);
        assert.deepEqual(idle.data, []);
        assert.equal(idle.nextCursor, rest.nextCursor);
        await expectError(await s.get('/v1/data/changes?collections=nope'), 400, 'bad_request');
      }),
    );

    it(
      'coalesces updates and a delete followed by a re-insert into the latest state',
      withSession(async (s) => {
        await s.h.push('daily_metrics', [
          metric('rhr', '2026-12-01', 50),
          metric('hrv', '2026-12-01', 60),
        ]);
        const start = await feed(s, null);
        await s.h.push('daily_metrics', [metric('rhr', '2026-12-01', 51, T0 + 1)]);
        await s.h.push('daily_metrics', [metric('rhr', '2026-12-01', 52, T0 + 2)]);
        // An older write loses and changes nothing.
        await s.h.push('daily_metrics', [metric('rhr', '2026-12-01', 1, T0 - 1)]);
        await s.h.remove('daily_metrics', ['hrv:2026-12-01']);
        await s.h.push('daily_metrics', [metric('hrv', '2026-12-01', 61, T0 + 3)]);
        await s.h.remove('activities', ['never-existed']);
        const next = await feed(s, start.nextCursor, 'include=records');
        assert.deepEqual(
          next.data.map((c) => [c.id, c.op]),
          [
            ['rhr:2026-12-01', 'upsert'],
            ['hrv:2026-12-01', 'upsert'],
          ],
        );
        const rhr = next.data[0]!.record as Record<string, unknown>;
        assert.equal((rhr.payload as Record<string, unknown>).value, 52);
        assert.equal(next.data[0]!.updatedAt, T0 + 2);

        await s.h.remove('daily_metrics', ['rhr:2026-12-01']);
        const deleted = await feed(s, next.nextCursor, 'include=records&collections=daily_metrics');
        assert.deepEqual(
          deleted.data.map((c) => [c.id, c.op, 'record' in c]),
          [['rhr:2026-12-01', 'delete', false]],
        );
      }),
    );

    it(
      'expires list and feed cursors when the score is hidden or shown again',
      withSession(async (s) => {
        await s.h.push('user_profile', [rec(1, { name: 'Ada', scoreDisplayMode: 'numbers' })]);
        await s.h.push('daily_metrics', [
          metric('ready_score', '2026-12-01', 70),
          metric('rhr', '2026-12-01', 50),
          metric('rhr', '2026-12-02', 49),
        ]);
        const cursors = async () => ({
          list: (await s.json('/v1/data/daily-metrics?limit=1')).nextCursor as string,
          raw: (await s.json('/v1/data/records/daily_metrics?limit=1')).nextCursor as string,
          feed: (await feed(s, null, 'limit=1')).nextCursor,
        });
        const expectExpired = async (c: Awaited<ReturnType<typeof cursors>>) => {
          for (const path of [
            `/v1/data/daily-metrics?limit=1&cursor=${encodeURIComponent(c.list)}`,
            `/v1/data/records/daily_metrics?limit=1&cursor=${encodeURIComponent(c.raw)}`,
            `/v1/data/changes?limit=1&cursor=${encodeURIComponent(c.feed)}`,
          ]) {
            await expectError(await s.get(path), 410, 'cursor_expired');
          }
        };

        // Shown, then hidden: a feed reader past the score keeps no stale copy
        // it could never be told to drop, a list reader never sees a page
        // shaped by the other visibility.
        const shown = await cursors();
        await s.h.push('user_profile', [rec(1, { name: 'Ada', scoreDisplayMode: 'hide' }, T0 + 1)]);
        await expectExpired(shown);

        // Hidden, then shown: the feed would otherwise never deliver the score
        // records it skipped.
        const hidden = await cursors();
        await s.h.push('user_profile', [
          rec(1, { name: 'Ada', scoreDisplayMode: 'numbers' }, T0 + 2),
        ]);
        await expectExpired(hidden);
        const fresh = await feed(s, null);
        assert.ok(fresh.data.some((c) => c.id === 'ready_score:2026-12-01'));
      }),
    );

    it(
      'withholds legacy integer-id score rows but emits their deletions, unlike deleted score keys',
      withSession(async (s) => {
        await s.h.push('user_profile', [HIDE_PROFILE]);
        await s.h.push('daily_metrics', [
          rec(5, { isoDate: '2026-12-01', metricKey: 'rhr', value: 50 }),
          // A row of the deprecated old app: an integer id, the key only in the payload.
          rec(6, { isoDate: '2026-12-01', metricKey: 'ready_score', value: 70 }),
          metric('ready_score', '2026-12-02', 72),
        ]);
        const start = await feed(s, null, 'include=records');
        assert.deepEqual(
          start.data.map((c) => c.id),
          [1, 5],
        );
        assert.deepEqual(ids(await s.json('/v1/data/daily-metrics')), [5]);
        assert.deepEqual(ids(await s.json('/v1/data/records/daily_metrics')), [5]);

        await s.h.remove('daily_metrics', [5, 6, 'ready_score:2026-12-02']);
        // An integer id is an opaque row number: its deletion names no key and
        // carries no value, and a reader never received row 6 under this
        // visibility (cursors expire when it changes). Only that some row was
        // deleted shows. The Ready Score rule reads a deletion's id alone, so
        // withholding integer-id deletions would leave every deleted old-app
        // row behind in every consumer. Text ids name their key and stay
        // withheld. (Data sharing reads the key the tombstone kept instead.)
        const next = await feed(s, start.nextCursor);
        assert.deepEqual(
          next.data.map((c) => [c.id, c.op]),
          [
            [5, 'delete'],
            [6, 'delete'],
          ],
        );
      }),
    );

    it(
      'expires cursors across a wipe and below the prune watermark',
      withSession(async (s) => {
        await s.h.push('daily_metrics', [
          metric('rhr', '2026-12-01', 50),
          metric('hrv', '2026-12-01', 60),
        ]);
        const page = await s.json('/v1/data/daily-metrics?limit=1');
        const before = await feed(s, null);
        await s.h.remove('daily_metrics', ['rhr:2026-12-01']);
        const afterDelete = await feed(s, before.nextCursor);
        assert.equal(afterDelete.data.length, 1);

        await s.h.pruneTombstones(Date.now() + 60_000);
        // A cursor older than the pruned deletion may have missed it.
        await expectError(
          await s.get(`/v1/data/changes?cursor=${encodeURIComponent(before.nextCursor)}`),
          410,
          'cursor_expired',
        );
        // A cursor at the watermark missed nothing, and a fresh read always works.
        assert.deepEqual((await feed(s, afterDelete.nextCursor)).data, []);
        const fresh = await feed(s, null);
        assert.deepEqual(
          fresh.data.map((c) => c.id),
          ['hrv:2026-12-01'],
        );

        await s.h.wipe();
        await expectError(
          await s.get(`/v1/data/changes?cursor=${encodeURIComponent(fresh.nextCursor)}`),
          410,
          'cursor_expired',
        );
        await expectError(
          await s.get(
            `/v1/data/daily-metrics?limit=1&cursor=${encodeURIComponent(page.nextCursor as string)}`,
          ),
          410,
          'cursor_expired',
        );
        assert.deepEqual((await feed(s, null)).data, []);
      }),
    );
  });

  describe('data API conformance: data sharing', () => {
    const custom = (...groups: string[]): SharingManifest =>
      ({ v: 1, mode: 'custom', groups }) as SharingManifest;

    /** A night with the day's stress values and its Sleep Score embedded. */
    const night = (id: string, isoDate: string) =>
      rec(id, {
        isoDate,
        sleepOnsetS: T0 / 1000,
        wakeTimeS: T0 / 1000 + 8 * 3600,
        sleepMeanStress: 37,
        sleepStressBurden: 0.25,
        sleepScore: 83,
      });

    async function seed(s: Session): Promise<void> {
      await s.h.push('user_profile', [rec(1, { name: 'Ada', customLogDefinitions: '[]' })]);
      await s.h.push('sleep_sessions', [night('n1', '2026-12-01')]);
      await s.h.push('daily_stress_burden', [rec('d1', { isoDate: '2026-12-01', burden: 0.4 })]);
      await s.h.push('daily_metrics', [
        metric('sleep_optimum_s', '2026-12-01', 28_800),
        metric('stress_level', '2026-12-01', 31),
        metric('rhr', '2026-12-01', 52),
      ]);
    }

    const groupsOf = (body: Record<string, unknown>) =>
      Object.fromEntries(
        (
          (body.sharing as { groups: { id: string; shared: boolean; accessible: boolean }[] })
            .groups ?? []
        ).map((g) => [g.id, [g.shared, g.accessible]]),
      );

    it(
      'serves a reader holding only data:read:sleep the sleep sessions without the stress values',
      withSession(async (s) => {
        await seed(s);
        await s.h.setSharing(custom('sleep', 'stress'));
        const sleepOnly = await s.h.token(['data:read:sleep']);
        if (!sleepOnly) return;
        const json = async (path: string) => {
          const res = await s.get(path, sleepOnly);
          const body = (await res.json()) as Record<string, unknown>;
          assert.equal(res.status, 200, `${path}: ${JSON.stringify(body)}`);
          return body;
        };
        const stripped = (payload: Record<string, unknown>) => {
          assert.equal(payload.sleepMeanStress, null);
          assert.equal(payload.sleepStressBurden, null);
          // The manifest does not share scores: withheld from every reader.
          assert.equal(payload.sleepScore, null);
        };

        // Typed REST.
        const sessions = await json('/v1/data/sleep-sessions');
        assert.deepEqual(ids(sessions), ['n1']);
        stripped((sessions.data as Record<string, unknown>[])[0]!);
        assert.deepEqual((sessions.meta as { withheld: string[] }).withheld, ['scores', 'stress']);
        stripped((await json('/v1/data/sleep-sessions/n1')).data as Record<string, unknown>);
        await expectError(
          await s.get('/v1/data/stress-burden', sleepOnly),
          403,
          'insufficient_scope',
        );
        const metrics = await json('/v1/data/daily-metrics');
        assert.deepEqual(ids(metrics), ['sleep_optimum_s:2026-12-01']);
        assert.ok((metrics.meta as { withheld: string[] }).withheld.includes('stress'));
        // The profile is basics; its Daily Log definitions are not.
        const profile = (await json('/v1/data/profile')).data as Record<string, unknown>;
        assert.equal(profile.name, 'Ada');
        assert.equal(profile.customLogDefinitions, null);

        // Raw REST: the same rows and fields; a filter on a withheld field matches nothing.
        const raw = await json('/v1/data/records/sleep_sessions');
        stripped((raw.data as { payload: Record<string, unknown> }[])[0]!.payload);
        assert.deepEqual(
          ids(await json('/v1/data/records/sleep_sessions?filter=sleepMeanStress:gt:0')),
          [],
        );
        stripped(
          ((await json('/v1/data/records/sleep_sessions/n1')).data as Record<string, unknown>)
            .payload as Record<string, unknown>,
        );
        await expectError(
          await s.get('/v1/data/records/daily_stress_burden', sleepOnly),
          403,
          'insufficient_scope',
        );
        assert.deepEqual(ids(await json('/v1/data/records/daily_metrics')), [
          'sleep_optimum_s:2026-12-01',
        ]);

        // The change feed, with the records (the policy change rewrote some in place: any order).
        const changes = await json('/v1/data/changes?include=records');
        const entries = changes.data as {
          collection: string;
          id: unknown;
          record?: { payload: Record<string, unknown> };
        }[];
        assert.deepEqual(entries.map((c) => `${c.collection}/${String(c.id)}`).sort(), [
          'daily_metrics/sleep_optimum_s:2026-12-01',
          'sleep_sessions/n1',
          'user_profile/1',
        ]);
        const record = entries.find((c) => c.id === 'n1')!.record!;
        stripped(record.payload);
        assert.ok((changes.meta as { withheld: string[] }).withheld.includes('stress'));

        // Counts and what the caller is told.
        const collections = await json('/v1/data/collections');
        const counts = new Map(
          (collections.data as { name: string; count: number }[]).map((c) => [c.name, c.count]),
        );
        assert.equal(counts.get('daily_stress_burden'), 0);
        assert.equal(counts.get('daily_metrics'), 1);
        assert.equal(counts.get('sleep_sessions'), 1);
        const who = await json('/v1/whoami');
        assert.equal((who.sharing as { mode: string }).mode, 'custom');
        assert.deepEqual(groupsOf(who).sleep, [true, true]);
        assert.deepEqual(groupsOf(who).stress, [true, false]);
        assert.deepEqual(groupsOf(who).heart, [false, false]);
        assert.deepEqual(groupsOf(who).basics, [true, true]);
        assert.deepEqual(groupsOf(collections), groupsOf(who));

        // A full reader of the same account reads the shared stress values.
        const full = (await s.json('/v1/data/sleep-sessions')).data as Record<string, unknown>[];
        assert.equal(full[0]!.sleepMeanStress, 37);
        assert.equal(full[0]!.sleepScore, null);
        assert.equal(((await s.json('/v1/data/stress-burden')).data as unknown[]).length, 1);

        // MCP.
        if (s.h.mcp) {
          const read = (await s.h.mcp(['data:read:sleep'], 'list_sleep_sessions', {})) as {
            rows: { id: unknown; payload: Record<string, unknown> }[];
            withheld?: string[];
          };
          assert.deepEqual(
            read.rows.map((r) => r.id),
            ['n1'],
          );
          stripped(read.rows[0]!.payload);
          assert.deepEqual(read.withheld, ['scores', 'stress']);
          const daily = (await s.h.mcp(['data:read:sleep'], 'list_daily_metrics', {})) as {
            rows: { id: unknown }[];
          };
          assert.deepEqual(
            daily.rows.map((r) => r.id),
            ['sleep_optimum_s:2026-12-01'],
          );
          await assert.rejects(s.h.mcp(['data:read:sleep'], 'list_daily_stress_burden', {}));
          const stressNight = (await s.h.mcp(['data:read'], 'list_sleep_sessions', {})) as {
            rows: { payload: Record<string, unknown> }[];
          };
          assert.equal(stressNight.rows[0]!.payload.sleepMeanStress, 37);
        }
      }),
    );

    it(
      'answers 403 not_shared for a group the manifest does not share, and expires cursors',
      withSession(async (s) => {
        await seed(s);
        const before = await feed(s, null);
        const page = await s.json('/v1/data/daily-metrics?limit=1');
        await s.h.setSharing(custom('sleep'));

        await expectError(await s.get('/v1/data/stress-burden'), 403, 'not_shared');
        await expectError(await s.get('/v1/data/records/daily_stress_burden'), 403, 'not_shared');
        const stressKey = await s.h.token(['data:read:stress']);
        if (stressKey) {
          // Not shared wins over not granted.
          await expectError(await s.get('/v1/data/stress-burden', stressKey), 403, 'not_shared');
          // A shared group outside the scopes is not granted.
          await expectError(
            await s.get('/v1/data/sleep-sessions', stressKey),
            403,
            'insufficient_scope',
          );
          // Every data scope reads basics.
          assert.equal((await s.get('/v1/data/profile', stressKey)).status, 200);
        }
        // The store no longer holds them: the data:read reader sees the shared rest only.
        assert.deepEqual(ids(await s.json('/v1/data/daily-metrics')), [
          'sleep_optimum_s:2026-12-01',
        ]);
        const stored = (await s.json('/v1/data/sleep-sessions')).data as Record<string, unknown>[];
        assert.equal(stored[0]!.sleepMeanStress, null);
        // A cursor issued before the change continues a view that no longer exists.
        await expectError(
          await s.get(`/v1/data/changes?cursor=${encodeURIComponent(before.nextCursor)}`),
          410,
          'cursor_expired',
        );
        await expectError(
          await s.get(
            `/v1/data/daily-metrics?limit=1&cursor=${encodeURIComponent(page.nextCursor as string)}`,
          ),
          410,
          'cursor_expired',
        );
        if (s.h.mcp) {
          await assert.rejects(s.h.mcp(['data:read'], 'list_daily_stress_burden', {}));
        }
      }),
    );

    it(
      "never names a withheld group's deletion in a scoped reader's change feed",
      withSession(async (s) => {
        await seed(s);
        const sleepOnly = await s.h.token(['data:read:sleep']);
        if (!sleepOnly) return;
        const scopedFeed = async (cursor: string | null) => {
          const query = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
          const res = await s.get(`/v1/data/changes${query}`, sleepOnly);
          const body = (await res.json()) as {
            data: Record<string, unknown>[];
            nextCursor: string;
          };
          assert.equal(res.status, 200, JSON.stringify(body));
          return body;
        };
        const start = await scopedFeed(null);
        const fullStart = await feed(s, null);
        // One id per call: a server may delete the ids of one request in any order.
        await s.h.remove('daily_metrics', ['stress_level:2026-12-01']);
        await s.h.remove('daily_metrics', ['sleep_optimum_s:2026-12-01']);
        await s.h.remove('daily_stress_burden', ['d1']);
        await s.h.remove('sleep_sessions', ['n1']);

        const after = await scopedFeed(start.nextCursor);
        assert.deepEqual(
          after.data.map((c) => [c.collection, c.id, c.op]),
          [
            ['daily_metrics', 'sleep_optimum_s:2026-12-01', 'delete'],
            ['sleep_sessions', 'n1', 'delete'],
          ],
        );
        const fullAfter = await feed(s, fullStart.nextCursor);
        assert.deepEqual(
          fullAfter.data.map((c) => c.id),
          ['stress_level:2026-12-01', 'sleep_optimum_s:2026-12-01', 'd1', 'n1'],
        );
      }),
    );

    it(
      "tells a scoped reader the deletions of the old app's rows of its groups, and no others",
      withSession(async (s) => {
        const stressOnly = await s.h.token(['data:read:stress']);
        if (!stressOnly) return;
        // Rows of the deprecated old app: an integer id, the key only in the payload.
        await s.h.push('daily_metrics', [
          rec(5, { isoDate: '2026-12-01', metricKey: 'stress_level', value: 3 }),
          rec(6, { isoDate: '2026-12-01', metricKey: 'rhr', value: 50 }),
          rec(7, { isoDate: '2026-12-01', metricKey: 'no_such_metric', value: 1 }),
        ]);
        const scopedFeed = async (cursor: string | null) => {
          const query = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
          const res = await s.get(`/v1/data/changes${query}`, stressOnly);
          const body = (await res.json()) as {
            data: Record<string, unknown>[];
            nextCursor: string;
          };
          assert.equal(res.status, 200, JSON.stringify(body));
          return body;
        };
        const start = await scopedFeed(null);
        assert.deepEqual(
          start.data.map((c) => c.id),
          [5],
        );
        const fullStart = await feed(s, null);
        // One id per call: a server may delete the ids of one request in any order.
        for (const id of [5, 6, 7]) await s.h.remove('daily_metrics', [id]);

        // The deletion of a row reaches exactly the readers its record reached:
        // an id that names no key tells nothing of another group's rows.
        const after = await scopedFeed(start.nextCursor);
        assert.deepEqual(
          after.data.map((c) => [c.id, c.op]),
          [[5, 'delete']],
        );
        const fullAfter = await feed(s, fullStart.nextCursor);
        assert.deepEqual(
          fullAfter.data.map((c) => [c.id, c.op]),
          [
            [5, 'delete'],
            [6, 'delete'],
            [7, 'delete'],
          ],
        );
      }),
    );

    it(
      'keeps a legacy data:read credential reading everything while all is shared',
      withSession(async (s) => {
        await seed(s);
        const sessions = await s.json('/v1/data/sleep-sessions');
        assert.equal((sessions.data as Record<string, unknown>[])[0]!.sleepMeanStress, 37);
        assert.equal((sessions.data as Record<string, unknown>[])[0]!.sleepScore, 83);
        assert.equal('meta' in sessions, false);
        assert.equal(((await s.json('/v1/data/stress-burden')).data as unknown[]).length, 1);
        assert.equal(((await s.json('/v1/data/daily-metrics')).data as unknown[]).length, 3);
        const changes = await feed(s, null, 'include=records');
        assert.equal(changes.data.length, 6);
        assert.equal('meta' in changes, false);
        const who = await s.json('/v1/whoami');
        assert.equal((who.sharing as { mode: string }).mode, 'all');
        assert.ok(Object.values(groupsOf(who)).every(([shared, ok]) => shared && ok));
        if (s.h.mcp) {
          const read = (await s.h.mcp(['data:read'], 'list_daily_stress_burden', {})) as {
            rows: unknown[];
            withheld?: unknown;
          };
          assert.equal(read.rows.length, 1);
          assert.equal(read.withheld, undefined);
        }
      }),
    );

    it(
      'treats both spellings of a Load key alike',
      withSession(async (s) => {
        await s.h.push('daily_metrics', [
          metric('body_load_score', '2026-12-01', 40),
          metric('load_score', '2026-12-02', 45),
          metric('rhr', '2026-12-02', 50),
        ]);
        const scores = await s.h.token(['data:read:scores']);
        const heart = await s.h.token(['data:read:heart']);
        if (!scores || !heart) return;
        const idsFor = async (token: string, path: string) => {
          const res = await s.get(path, token);
          const body = (await res.json()) as Record<string, unknown>;
          assert.equal(res.status, 200, JSON.stringify(body));
          return ids(body);
        };
        assert.deepEqual(
          await idsFor(scores, '/v1/data/daily-metrics?metric=load_score&order=asc'),
          ['body_load_score:2026-12-01', 'load_score:2026-12-02'],
        );
        assert.deepEqual(await idsFor(heart, '/v1/data/daily-metrics?metric=load_score'), []);
        assert.deepEqual(await idsFor(heart, '/v1/data/daily-metrics'), ['rhr:2026-12-02']);
        await s.h.setSharing(custom('heart'));
        assert.deepEqual(ids(await s.json('/v1/data/daily-metrics?metric=body_load_score')), []);
        assert.deepEqual(ids(await s.json('/v1/data/records/daily_metrics')), ['rhr:2026-12-02']);
      }),
    );
  });

  describe('data API conformance: webhooks', () => {
    /** An endpoint, created through the API or configured in the environment. */
    async function endpoint(
      s: Session,
      config: Omit<ConformanceEndpointConfig, 'secret'>,
    ): Promise<{ id: string; secret: string }> {
      const w = s.h.webhooks!;
      if (w.managedBy === 'environment') {
        const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
        return { id: await w.configure!({ ...config, secret }), secret };
      }
      const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
      const res = await call(s, 'POST', '/v1/webhooks', full, config);
      const body = (await res.json()) as { data: { id: string; secret: string } };
      assert.equal(res.status, 201, JSON.stringify(body));
      return body.data;
    }

    const call = (s: Session, method: string, path: string, token: string | null, body?: unknown) =>
      s.h.request(path, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    /** Verifies a sent request's signature at its own timestamp (the server's clock is driven). */
    const signedWith = (r: ConformanceSentRequest, secret: string) =>
      verifyWebhook({
        body: r.body,
        headers: r.headers,
        secret,
        now: Number(r.headers['webhook-timestamp']) * 1000,
      });

    const events = (s: Session) =>
      s.h.webhooks!.sent().map((r) => ({ ...r, event: JSON.parse(r.body) as SentEvent }));

    const withWebhooks = (fn: (s: Session) => Promise<void>) =>
      withSession(async (s) => {
        if (!s.h.webhooks) return;
        await fn(s);
      });

    it(
      'enforces the webhook scopes, and never shows a secret after creation',
      withWebhooks(async (s) => {
        const w = s.h.webhooks!;
        const dataOnly = await s.h.token(['data:read']);
        const readOnly = await s.h.token(['webhooks:read']);
        const writeOnly = await s.h.token(['webhooks:write']);
        const full = await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']);
        assert.ok(full, 'the harness must issue a token with every scope');

        await expectError(await call(s, 'GET', '/v1/webhooks', null), 401, 'unauthorized');
        await expectError(
          await call(s, 'GET', '/v1/webhooks', dataOnly),
          403,
          'insufficient_scope',
        );
        if (readOnly) {
          assert.equal((await call(s, 'GET', '/v1/webhooks', readOnly)).status, 200);
          await expectError(
            await call(s, 'POST', '/v1/webhooks', readOnly, { url: 'https://a.example/' }),
            403,
            'insufficient_scope',
          );
        }

        const created = await endpoint(s, { url: 'https://a.example/hook' });
        if (w.managedBy === 'api') {
          assert.match(created.secret, /^whsec_/);
          if (writeOnly) {
            const thin = await call(s, 'POST', '/v1/webhooks', writeOnly, {
              url: 'https://b.example/hook',
            });
            assert.equal(thin.status, 201);
            await expectError(
              await call(s, 'POST', '/v1/webhooks', writeOnly, {
                url: 'https://c.example/hook',
                includeRecords: true,
              }),
              403,
              'insufficient_scope',
            );
          }
        } else {
          // Configured in the environment: every endpoint write answers 405.
          for (const [method, path, body] of [
            ['POST', '/v1/webhooks', { url: 'https://b.example/hook' }],
            ['PATCH', `/v1/webhooks/${created.id}`, { description: 'x' }],
            ['DELETE', `/v1/webhooks/${created.id}`, undefined],
            ['POST', `/v1/webhooks/${created.id}/rotate-secret`, undefined],
          ] as const) {
            await expectError(
              await call(s, method, path, full, body),
              405,
              'managed_by_environment',
            );
          }
        }

        const list = (await (await call(s, 'GET', '/v1/webhooks', full)).json()) as {
          data: Record<string, unknown>[];
        };
        const one = (await (await call(s, 'GET', `/v1/webhooks/${created.id}`, full)).json()) as {
          data: Record<string, unknown>;
        };
        for (const shown of [...list.data, one.data]) {
          assert.equal(JSON.stringify(shown).includes(created.secret), false);
          assert.equal('secret' in shown, false);
        }
        assert.equal(one.data.url, 'https://a.example/hook');
        await expectError(await call(s, 'GET', '/v1/webhooks/nope', full), 404, 'not_found');
      }),
    );

    it(
      'refuses a URL-only change of an endpoint that sends records without data:read',
      withWebhooks(async (s) => {
        if (s.h.webhooks!.managedBy !== 'api') return;
        const writeOnly = await s.h.token(['webhooks:write']);
        const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
        if (!writeOnly) return;
        const { id } = await endpoint(s, { url: 'https://a.example/hook', includeRecords: true });
        await expectError(
          await call(s, 'PATCH', `/v1/webhooks/${id}`, writeOnly, {
            url: 'https://evil.example/hook',
          }),
          403,
          'insufficient_scope',
        );
        const after = (await (await call(s, 'GET', `/v1/webhooks/${id}`, full)).json()) as {
          data: Record<string, unknown>;
        };
        assert.equal(after.data.url, 'https://a.example/hook');
        // Disabling and the description need only webhooks:write.
        const off = await call(s, 'PATCH', `/v1/webhooks/${id}`, writeOnly, {
          enabled: false,
          description: 'paused',
        });
        assert.equal(off.status, 200);
        await expectError(
          await call(s, 'PATCH', `/v1/webhooks/${id}`, writeOnly, { enabled: true }),
          403,
          'insufficient_scope',
        );
        await expectError(
          await call(s, 'PATCH', `/v1/webhooks/${id}`, full, { colour: 'red' }),
          400,
          'bad_request',
        );
        await expectError(
          await call(s, 'PATCH', `/v1/webhooks/${id}`, full, { url: 'ftp://a.example/' }),
          400,
          'bad_request',
        );
      }),
    );

    it(
      'never sends a queued full-record body to the new URL of a thin endpoint',
      withWebhooks(async (s) => {
        const w = s.h.webhooks!;
        if (w.managedBy !== 'api') return;
        const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
        const { id } = await endpoint(s, { url: 'https://old.example/hook', includeRecords: true });
        w.respondWith(500);
        await s.h.push('activities', [rec('a1', { startedAtUtc: T0, note: 'private' })]);
        await w.tick();
        const [first] = events(s);
        assert.equal(first!.url, 'https://old.example/hook');
        assert.ok(Array.isArray(first!.event.data.records));

        const writeOnly = await s.h.token(['webhooks:write']);
        if (writeOnly) {
          // Retrying a body that holds records needs data:read as well.
          await expectError(
            await call(
              s,
              'POST',
              `/v1/webhooks/${id}/deliveries/${first!.headers['webhook-id']!}/retry`,
              writeOnly,
            ),
            403,
            'insufficient_scope',
          );
        }

        const patched = await call(s, 'PATCH', `/v1/webhooks/${id}`, full, {
          url: 'https://new.example/hook',
          includeRecords: false,
        });
        assert.equal(patched.status, 200);
        w.respondWith(200);
        w.advance(DAY);
        await w.tick();
        const after = events(s).slice(1);
        assert.equal(after.length, 1);
        assert.equal(after[0]!.url, 'https://new.example/hook');
        assert.equal(after[0]!.event.type, 'records.changed');
        assert.deepEqual(after[0]!.event.data.upserted, ['a1']);
        assert.equal(after[0]!.event.data.records, undefined);
        assert.deepEqual(after[0]!.event.data.cursor, first!.event.data.cursor);
        assert.ok(!after[0]!.body.includes('private'));

        const log = (await (
          await call(s, 'GET', `/v1/webhooks/${id}/deliveries`, full)
        ).json()) as { data: Record<string, unknown>[] };
        const old = log.data.find((d) => d.id === first!.headers['webhook-id'])!;
        assert.equal(old.status, 'cancelled');
        assert.equal(old.body, null);
        await expectError(
          await call(s, 'POST', `/v1/webhooks/${id}/deliveries/${old.id as string}/retry`, full),
          410,
          'delivery_expired',
        );
      }),
    );

    it(
      'signs every event, keeps the hidden score out and shows bodies only with data:read',
      withWebhooks(async (s) => {
        const w = s.h.webhooks!;
        const readOnly = await s.h.token(['webhooks:read']);
        const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
        const { id, secret } = await endpoint(s, {
          url: 'https://a.example/hook',
          includeRecords: true,
        });
        await s.h.push('user_profile', [HIDE_PROFILE]);
        await s.h.push('daily_metrics', [
          metric('ready_score', '2026-12-01', 70),
          metric('rhr', '2026-12-01', 50),
        ]);
        await w.tick();
        const sent = events(s);
        assert.ok(sent.length >= 1);
        for (const r of sent) {
          assert.ok(signedWith(r, secret), 'signature');
          assert.ok(!r.body.includes('ready_score'), 'no hidden score in an event');
        }
        const metrics = sent.find((r) => r.event.data.collection === 'daily_metrics')!;
        assert.deepEqual(metrics.event.data.upserted, ['rhr:2026-12-01']);

        const path = `/v1/webhooks/${id}/deliveries`;
        const withData = (await (await call(s, 'GET', path, full)).json()) as {
          data: Record<string, unknown>[];
          nextCursor: string | null;
        };
        assert.ok(withData.data.every((d) => d.body !== null));
        if (readOnly) {
          const noData = (await (await call(s, 'GET', path, readOnly)).json()) as {
            data: Record<string, unknown>[];
          };
          assert.equal(noData.data.length, withData.data.length);
          assert.ok(noData.data.every((d) => d.body === null && d.responseExcerpt === null));
        }
        await expectError(await call(s, 'GET', `${path}?cursor=garbage`, full), 400, 'bad_request');
      }),
    );

    it(
      'stops showing a logged body that names the Ready Score once the score is hidden',
      withWebhooks(async (s) => {
        const w = s.h.webhooks!;
        const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
        const { id } = await endpoint(s, { url: 'https://a.example/hook', includeRecords: true });
        await s.h.push('daily_metrics', [metric('ready_score', '2026-12-01', 70)]);
        await w.tick();
        const path = `/v1/webhooks/${id}/deliveries`;
        type Log = { data: { id: string; body: unknown; responseExcerpt: unknown }[] };
        const shown = (await (await call(s, 'GET', path, full)).json()) as Log;
        const scored = shown.data.find((d) => JSON.stringify(d.body).includes('ready_score'));
        assert.ok(scored, 'the body names the score while it is shown');

        await s.h.push('user_profile', [HIDE_PROFILE]);
        const hidden = (await (await call(s, 'GET', path, full)).json()) as Log;
        const after = hidden.data.find((d) => d.id === scored.id)!;
        assert.equal(after.body, null);
        assert.equal(after.responseExcerpt, null);
        assert.ok(!JSON.stringify(hidden).includes('ready_score'));
      }),
    );

    it(
      'never retries a body naming the Ready Score once the score is hidden',
      withWebhooks(async (s) => {
        const w = s.h.webhooks!;
        const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
        const { id } = await endpoint(s, { url: 'https://a.example/hook', includeRecords: true });
        w.respondWith(500);
        await s.h.push('daily_metrics', [metric('ready_score', '2026-12-01', 70)]);
        await w.tick();
        const failed = events(s).find((r) => r.event.data.collection === 'daily_metrics')!;
        assert.ok(failed.body.includes('ready_score'));
        await s.h.push('user_profile', [HIDE_PROFILE]);
        w.respondWith(200);
        await expectError(
          await call(
            s,
            'POST',
            `/v1/webhooks/${id}/deliveries/${failed.headers['webhook-id']!}/retry`,
            full,
          ),
          410,
          'delivery_expired',
        );
        w.advance(DAY);
        await w.tick();
        assert.ok(
          !events(s)
            .slice(1)
            .some((r) => r.body.includes('ready_score')),
        );
      }),
    );

    it(
      'queues a test on request and retries a failed delivery until it is gone',
      withWebhooks(async (s) => {
        const w = s.h.webhooks!;
        const full = (await s.h.token(['data:read', 'webhooks:read', 'webhooks:write']))!;
        const writeOnly = await s.h.token(['webhooks:write']);
        const thin = await endpoint(s, { url: 'https://thin.example/hook' });

        const sentBefore = w.sent().length;
        const test = await call(s, 'POST', `/v1/webhooks/${thin.id}/test`, full);
        const tested = (await test.json()) as { data: Record<string, unknown> };
        assert.equal(test.status, 202, JSON.stringify(tested));
        assert.equal(tested.data.eventType, 'webhook.test');
        assert.equal(tested.data.status, 'pending');
        assert.equal(w.sent().length, sentBefore, 'a test is queued, not sent within the request');
        await w.tick();
        const testEvent = events(s).at(-1)!;
        assert.equal(testEvent.event.type, 'webhook.test');
        assert.ok(signedWith(testEvent, thin.secret));
        // An event without data is retried with webhooks:write alone.
        const testRetried = await call(
          s,
          'POST',
          `/v1/webhooks/${thin.id}/deliveries/${tested.data.id as string}/retry`,
          writeOnly ?? full,
        );
        assert.equal(testRetried.status, 202, await testRetried.clone().text());
        await w.tick();
        assert.equal(events(s).at(-1)!.headers['webhook-id'], tested.data.id);

        w.respondWith(500);
        await s.h.push('activities', [rec('a1', { startedAtUtc: T0 })]);
        await w.tick();
        const failed = events(s).at(-1)!;
        const deliveryId = failed.headers['webhook-id']!;
        const retryPath = `/v1/webhooks/${thin.id}/deliveries/${deliveryId}/retry`;
        w.respondWith(200);
        if (writeOnly) {
          // A thin body names records by id: retrying it needs data scopes covering them.
          await expectError(await call(s, 'POST', retryPath, writeOnly), 403, 'insufficient_scope');
        }
        const activityWriter = await s.h.token(['data:read:activity', 'webhooks:write']);
        const retried = await call(s, 'POST', retryPath, activityWriter ?? full);
        assert.equal(retried.status, 202);
        await w.tick();
        const resent = events(s).at(-1)!;
        assert.equal(resent.headers['webhook-id'], deliveryId, 'the same webhook-id');
        assert.equal(resent.body, failed.body, 'the same body');

        await s.h.wipe();
        await expectError(await call(s, 'POST', retryPath, full), 410, 'delivery_expired');
        await expectError(
          await call(s, 'POST', `/v1/webhooks/${thin.id}/deliveries/nope/retry`, full),
          404,
          'not_found',
        );
      }),
    );
  });
}
export * from './sharing-webhooks.js';
