import assert from 'node:assert/strict';

import type { RecordId, RecordWrite } from '@zykeco/sync-protocol';

import type { Scope } from '../scopes.js';

/**
 * The data API conformance suite. Both servers run it in their own CI against
 * their real write path, so the two cannot drift: what one server answers, the
 * other answers too.
 *
 * Framework-neutral: pass your runner's `describe` and `it` (node:test,
 * Vitest, …). Assertions throw `node:assert` errors.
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
  close: () => Promise<void>;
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
        assert.equal(collections.length, 14);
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
        // deleted shows. Withholding integer-id deletions would leave every
        // deleted old-app row behind in every consumer, as a tombstone cannot
        // tell a score row from any other. Text ids name their key and stay
        // withheld.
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
}
