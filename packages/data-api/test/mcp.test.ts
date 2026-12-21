import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { createClient, type Client } from '@libsql/client';
import type { RecordWrite } from '@zykeco/sync-protocol';

import { createMcpReader, isMcpRead, loadUserPreferences, type SqlClient } from '../src/index.js';
import { createTestStore, pushRecords, type TestStore } from './harness.js';

const DAY = '2026-12-01';
const WINTER = 60;
const SUMMER = 120;
const DST = Date.UTC(2026, 2, 29, 1);
const FIRST_ZONE = Date.UTC(2026, 0, 1);

const rec = (id: number | string, payload: Record<string, unknown>, updatedAt = 1): RecordWrite =>
  ({ id, updatedAt, payloadVersion: 1, payload }) as RecordWrite;

const metric = (id: number | string, isoDate: string, metricKey: string, value: number) =>
  rec(id, { isoDate, metricKey, value });

async function put(store: TestStore, collection: string, rows: RecordWrite[]) {
  await pushRecords(store.client, collection, rows);
}

async function withZones(store: TestStore) {
  await put(store, 'user_timezones', [
    rec(1, { timezone: 'Europe/Berlin', utcOffsetMinutes: WINTER, effectiveFrom: FIRST_ZONE }),
    rec(2, { timezone: 'Europe/Berlin', utcOffsetMinutes: SUMMER, effectiveFrom: DST }),
  ]);
}

describe('createMcpReader', () => {
  let store: TestStore;

  before(async () => {
    store = await createTestStore();
  });

  after(() => store.close());

  it('orders metrics by day descending, then key ascending, with a valueType', async () => {
    const s = await createTestStore();
    try {
      await put(s, 'daily_metrics', [
        metric(1, '2026-11-30', 'steps', 9000),
        metric(2, DAY, 'steps', 8000),
        metric(3, DAY, 'resting_bpm', 50),
      ]);
      const { rows } = (await createMcpReader(s.client).listDailyMetrics({})).result;
      assert.deepEqual(
        rows.map((r) => [r.isoDate, r.metricKey, r.valueType]),
        [
          [DAY, 'resting_bpm', 'bpm'],
          [DAY, 'steps', 'count'],
          ['2026-11-30', 'steps', 'count'],
        ],
      );
      // The envelope id first, the payload lifted next to it, no envelope updatedAt.
      assert.deepEqual(Object.keys(rows[0]!), ['id', 'isoDate', 'metricKey', 'value', 'valueType']);
    } finally {
      s.close();
    }
  });

  it('serves body_load_* as load_* and matches both spellings, unless told not to', async () => {
    const s = await createTestStore();
    try {
      await put(s, 'daily_metrics', [
        metric(1, '2026-11-30', 'body_load_score', 40),
        metric(2, DAY, 'load_score', 50),
      ]);
      const aliased = (
        await createMcpReader(s.client).listDailyMetrics({
          metricKey: 'body_load_score',
        })
      ).result;
      assert.deepEqual(
        aliased.rows.map((r) => [r.id, r.metricKey]),
        [
          [2, 'load_score'],
          [1, 'load_score'],
        ],
      );
      const queried = (
        await createMcpReader(s.client).queryCollection({
          collection: 'daily_metrics',
          filters: [{ key: 'metricKey', op: 'eq', value: 'load_score' }],
        })
      ).result;
      assert.deepEqual(queried.rows.map((r) => r.metricKey).sort(), ['load_score', 'load_score']);

      const plain = createMcpReader(s.client, { canonicalLoadKeys: false });
      const exact = (await plain.listDailyMetrics({ metricKey: 'load_score' })).result;
      assert.deepEqual(
        exact.rows.map((r) => r.id),
        [2],
      );
      const stored = (await plain.queryCollection({ collection: 'daily_metrics' })).result;
      assert.deepEqual(stored.rows.map((r) => r.metricKey).sort(), [
        'body_load_score',
        'load_score',
      ]);
    } finally {
      s.close();
    }
  });

  it('gives the scores stored at ten times on the app scale, and nothing else', async () => {
    const s = await createTestStore();
    try {
      await put(s, 'daily_metrics', [
        metric('ready_score:2026-12-01', DAY, 'ready_score', 71),
        metric('ready_score_7d:2026-12-01', DAY, 'ready_score_7d', 72.35),
        metric(7, DAY, 'body_load_score', 54),
        metric('load_from_activities:2026-12-01', DAY, 'load_from_activities', 123.4),
        metric('load_target_30d:2026-12-01', DAY, 'load_target_30d', 48),
        // Not stored at ten times: the new app's daily Sleep, the other Load metrics, the markers.
        metric('sleep_score:2026-12-01', DAY, 'sleep_score', 8.3),
        metric('sleep_score_7d:2026-12-01', DAY, 'sleep_score_7d', 8.1),
        metric('load_activity_count:2026-12-01', DAY, 'load_activity_count', 3),
        metric('load_ratio:2026-12-01', DAY, 'load_ratio', 1.2),
        metric('ready_score_calc_version:2026-12-01', DAY, 'ready_score_calc_version', 4),
        rec('load_cardio:2026-12-01', { isoDate: DAY, metricKey: 'load_cardio', value: null }),
      ]);
      const reader = createMcpReader(s.client);
      const daily = new Map(
        (await reader.listDailyMetrics({})).result.rows.map((r) => [r.id, r.value]),
      );
      assert.deepEqual(Object.fromEntries(daily), {
        'ready_score:2026-12-01': 7.1,
        'ready_score_7d:2026-12-01': 7.235,
        '7': 5.4,
        'load_from_activities:2026-12-01': 12.34,
        'load_target_30d:2026-12-01': 4.8,
        'sleep_score:2026-12-01': 8.3,
        'sleep_score_7d:2026-12-01': 8.1,
        'load_activity_count:2026-12-01': 3,
        'load_ratio:2026-12-01': 1.2,
        'ready_score_calc_version:2026-12-01': 4,
        'load_cardio:2026-12-01': null,
      });
      // The stored spelling converts too when a server keeps it.
      const raw = createMcpReader(s.client, { canonicalLoadKeys: false });
      const legacy = (await raw.listDailyMetrics({ metricKey: 'body_load_score' })).result.rows;
      assert.deepEqual(
        legacy.map((r) => [r.metricKey, r.value]),
        [['body_load_score', 5.4]],
      );

      await put(s, 'sleep_sessions', [
        rec('night', { isoDate: DAY, sleepScore: 74, sleepScoreValidNights: 12 }),
      ]);
      const night = (await reader.listSleepSessions({})).result.rows[0]!;
      const payload = night.payload as Record<string, unknown>;
      assert.equal(payload.sleepScore, 7.4);
      assert.equal(payload.sleepScoreValidNights, 12);

      await put(s, 'activities', [
        rec('run', {
          startedAtUtc: 1,
          loadScore: 61,
          cardioLoad: 42.5,
          movementLoad: 18,
          trimp: 80,
        }),
      ]);
      const listed = (await reader.listActivities({})).result.rows[0]!;
      const got = (await reader.getActivity({ id: 'run' })).result.activity!;
      for (const row of [listed, got]) {
        assert.deepEqual(
          [row.loadScore, row.cardioLoad, row.movementLoad, row.trimp],
          [6.1, 4.25, 1.8, 80],
        );
      }

      // Weekly metrics have no ten-times contract: a matching key passes through as stored.
      await put(s, 'weekly_metrics', [
        rec('ready_score:2026-11-30', {
          weekStartIsoDate: '2026-11-30',
          metricKey: 'ready_score',
          value: 7.2,
        }),
      ]);
      const weekly = (await reader.listWeeklyMetrics({})).result.rows;
      assert.deepEqual(
        weekly.map((r) => [r.metricKey, r.value]),
        [['ready_score', 7.2]],
      );

      // query_collection keeps the stored values: its filters compare them in SQL.
      const queried = (
        await reader.queryCollection({
          collection: 'daily_metrics',
          filters: [{ key: 'metricKey', op: 'eq', value: 'ready_score' }],
        })
      ).result.rows;
      assert.deepEqual(
        queried.map((r) => r.value),
        [71],
      );
    } finally {
      s.close();
    }
  });

  it('takes the valueType rule a server passes', async () => {
    const s = await createTestStore();
    try {
      await put(s, 'weekly_metrics', [
        rec(1, { weekStartIsoDate: DAY, metricKey: 'vo2_max', value: 1 }),
      ]);
      const { rows } = (
        await createMcpReader(s.client, {
          valueType: () => 'score',
        }).listWeeklyMetrics({})
      ).result;
      assert.equal(rows[0]!.valueType, 'score');
    } finally {
      s.close();
    }
  });

  describe('a hidden Ready Score', () => {
    it('never leaves a metric read, and a page is filled from the rows behind it', async () => {
      const s = await createTestStore();
      try {
        await put(s, 'user_profile', [rec(1, { scoreDisplayMode: 'hide' })]);
        await put(s, 'daily_metrics', [
          metric(1, DAY, 'ready_score', 70),
          metric(2, DAY, 'ready_score_7d', 68),
          metric(3, DAY, 'ready_score_calc_version', 2),
          metric(4, DAY, 'steps', 8000),
          metric(5, '2026-11-30', 'steps', 7000),
        ]);
        await put(s, 'weekly_metrics', [
          rec(6, { weekStartIsoDate: DAY, metricKey: 'ready_score', value: 70 }),
          rec(7, { weekStartIsoDate: DAY, metricKey: 'steps', value: 9 }),
        ]);
        const reader = createMcpReader(s.client);

        const page = (await reader.listDailyMetrics({ limit: 2 })).result;
        assert.deepEqual(
          page.rows.map((r) => r.id),
          [4, 5],
        );
        const daily = (await reader.queryCollection({ collection: 'daily_metrics' })).result;
        assert.deepEqual(daily.rows.map((r) => r.id).sort(), [4, 5]);
        const filtered = (
          await reader.queryCollection({
            collection: 'daily_metrics',
            filters: [{ key: 'metricKey', op: 'eq', value: 'ready_score' }],
          })
        ).result;
        assert.deepEqual(filtered.rows, []);
        const weekly = (await reader.listWeeklyMetrics({})).result;
        assert.deepEqual(
          weekly.rows.map((r) => r.id),
          [7],
        );
        const weeklyRaw = (await reader.queryCollection({ collection: 'weekly_metrics' })).result;
        assert.deepEqual(
          weeklyRaw.rows.map((r) => r.id),
          [7],
        );
      } finally {
        s.close();
      }
    });

    it('is shown again under every other mode', async () => {
      const s = await createTestStore();
      try {
        await put(s, 'daily_metrics', [metric(1, DAY, 'ready_score', 70)]);
        let version = 1;
        for (const mode of [undefined, 'numbers', 'wording']) {
          await put(s, 'user_profile', [rec(1, { scoreDisplayMode: mode }, version++)]);
          const { rows } = (await createMcpReader(s.client).listDailyMetrics({})).result;
          assert.equal(rows.length, 1, String(mode));
        }
      } finally {
        s.close();
      }
    });
  });

  it('decorates instants with the zone in effect, and before the history by the rule given', async () => {
    const s = await createTestStore();
    try {
      await withZones(s);
      const before = Date.UTC(2025, 11, 31, 12);
      const summer = Date.UTC(2026, 4, 19, 10, 1, 2);
      await put(s, 'daily_stress_burden', [
        rec(1, { isoDate: '2026-05-19', peakScoreUtc: summer }),
        rec(2, { isoDate: '2025-12-31', peakScoreUtc: before }),
        rec(3, { isoDate: '2025-12-30' }),
      ]);
      const oldest = (await createMcpReader(s.client).listDailyStressBurden({})).result;
      assert.deepEqual(
        oldest.rows.map((r) => r.peakScoreTz),
        ['2026-05-19T12:01:02+02:00', '2025-12-31T13:00:00+01:00', null],
      );
      const none = (
        await createMcpReader(s.client, {
          zoneBeforeHistory: 'none',
        }).listDailyStressBurden({})
      ).result;
      assert.deepEqual(
        none.rows.map((r) => r.peakScoreTz),
        ['2026-05-19T12:01:02+02:00', null, null],
      );
    } finally {
      s.close();
    }
  });

  it('nests sleep sessions and decorates only the values present', async () => {
    const s = await createTestStore();
    try {
      await withZones(s);
      const onset = Date.UTC(2026, 4, 19, 21) / 1000;
      await put(s, 'sleep_sessions', [
        rec(
          'night-1',
          {
            isoDate: '2026-05-19',
            sleepOnsetS: onset,
            wasoS: 1800,
            sleepDeficitS: -3600,
            cycles: [{ startS: onset, stage: 'light' }, 'odd'],
          },
          9,
        ),
        rec('night-0', { isoDate: '2026-05-18' }, 8),
      ]);
      const { rows } = (await createMcpReader(s.client).listSleepSessions({})).result;
      assert.deepEqual(rows[0], {
        id: 'night-1',
        updatedAt: 9,
        payload: {
          isoDate: '2026-05-19',
          sleepOnsetS: onset,
          wasoS: 1800,
          sleepDeficitS: -3600,
          cycles: [{ startS: onset, stage: 'light', startTz: '2026-05-19T23:00:00+02:00' }, 'odd'],
          sleepOnsetTz: '2026-05-19T23:00:00+02:00',
          wasoR: '00:30:00',
          sleepDeficitR: '-01:00:00',
        },
      });
      assert.deepEqual(rows[1], {
        id: 'night-0',
        updatedAt: 8,
        payload: { isoDate: '2026-05-18', cycles: [] },
      });
    } finally {
      s.close();
    }
  });

  it('pages heart rate ascending by a numeric cursor, with inclusive bounds', async () => {
    const s = await createTestStore();
    try {
      const m = (i: number) => Date.UTC(2026, 4, 19, 10, i);
      await put(s, 'heart_rate_minute', [
        rec(1, { minuteStartUtc: m(0), bpmMean: 60, deviceId: 1 }),
        rec('b:1', { minuteStartUtc: m(1), bpmMean: 61, deviceId: 'b' }),
        rec(3, { minuteStartUtc: m(2), bpmMean: 62, deviceId: 1 }),
      ]);
      const reader = createMcpReader(s.client);
      const first = (await reader.listHeartRateMinute({ limit: 2 })).result;
      assert.deepEqual(
        first.rows.map((r) => r.id),
        [1, 'b:1'],
      );
      assert.equal(first.nextCursor, m(1));
      assert.equal(first.rows[0]!.minuteStartTz, null);
      const second = (await reader.listHeartRateMinute({ limit: 2, cursor: m(1) })).result;
      assert.deepEqual(
        second.rows.map((r) => r.id),
        [3],
      );
      assert.equal(second.nextCursor, null);
      const bounded = (
        await reader.listHeartRateMinute({
          fromUtcMs: m(0),
          toUtcMs: m(2),
          deviceId: 1,
        })
      ).result;
      assert.deepEqual(
        bounded.rows.map((r) => r.id),
        [1, 3],
      );
      const byText = (await reader.listHeartRateMinute({ deviceId: 'b' })).result;
      assert.deepEqual(
        byText.rows.map((r) => r.id),
        ['b:1'],
      );
    } finally {
      s.close();
    }
  });

  it('lists SpO₂ readings newest first, by range, source and device', async () => {
    const s = await createTestStore();
    try {
      const h = (i: number) => Date.UTC(2026, 11, 1, i);
      await put(s, 'user_timezones', [
        rec('tz', {
          timezone: 'Europe/Berlin',
          type: 'initial',
          utcOffsetMinutes: 60,
          effectiveFrom: h(0),
        }),
      ]);
      await put(s, 'spo2_readings', [
        rec(`a:${h(1)}`, { measuredAtUtc: h(1), value: 97, source: 'automatic', deviceId: 'a' }),
        rec(`a:${h(2)}`, { measuredAtUtc: h(2), value: 95, source: 'automatic', deviceId: 'a' }),
        rec('manual', { measuredAtUtc: h(3), value: 98, source: 'on_demand', deviceId: '0851550' }),
      ]);
      const reader = createMcpReader(s.client);
      const list = async (args: Parameters<typeof reader.listSpo2Readings>[0]) =>
        (await reader.listSpo2Readings(args)).result.rows;
      const all = await list({});
      assert.deepEqual(
        all.map((r) => r.id),
        ['manual', `a:${h(2)}`, `a:${h(1)}`],
      );
      assert.equal(all[0]!.measuredAtTz, '2026-12-01T04:00:00+01:00');
      const valuesOf = async (args: Parameters<typeof list>[0]) =>
        (await list(args)).map((r) => r.value);
      assert.deepEqual(await valuesOf({ fromUtcMs: h(1), toUtcMs: h(2) }), [95, 97]);
      assert.deepEqual(await valuesOf({ source: 'on_demand' }), [98]);
      assert.deepEqual(await valuesOf({ deviceId: 'a', limit: 1 }), [95]);
      assert.deepEqual(await valuesOf({ deviceId: '0851550' }), [98]);
    } finally {
      s.close();
    }
  });

  it('reads an activity by its id as given, with its attachment', async () => {
    const s = await createTestStore();
    try {
      await pushRecords(s.client, 'activities', [
        { ...rec(700, { type: 'run', startedAtUtc: 1 }), attachment: { heartRate: [120] } },
        rec('a-1', { type: 'ride', startedAtUtc: 2 }),
      ] as RecordWrite[]);
      const reader = createMcpReader(s.client);
      assert.deepEqual((await reader.getActivity({ id: 700 })).result.activity, {
        id: 700,
        type: 'run',
        startedAtUtc: 1,
        attachment: { heartRate: [120] },
      });
      assert.equal((await reader.getActivity({ id: '700' })).result.activity, null);
      assert.deepEqual((await reader.getActivity({ id: 'a-1' })).result.activity?.attachment, null);
      const listed = (await reader.listActivities({ startedFromUtcMs: 1, startedToUtcMs: 2 }))
        .result;
      assert.deepEqual(
        listed.rows.map((r) => r.id),
        ['a-1', 700],
      );
      assert.equal('attachment' in listed.rows[0]!, false);
    } finally {
      s.close();
    }
  });

  it('presents log entries with their definitions once, dropping rows it cannot narrow', async () => {
    const s = await createTestStore();
    try {
      await withZones(s);
      await put(s, 'user_profile', [
        rec(1, {
          customLogDefinitions: JSON.stringify([
            { id: '__proto__', source: 'user', label: 'Hostile', fields: null },
            {
              id: 'usr_mag',
              source: 'user',
              label: 'Magnesium',
              fields: JSON.stringify([{ id: 'dose', kind: 'dose', label: 'Dose', unit: 'mg' }]),
            },
          ]),
        }),
      ]);
      const at = Date.UTC(2026, 4, 19, 18, 30);
      await put(s, 'log_entries', [
        rec(1, {
          definitionId: 'usr_mag',
          isoDate: '2026-05-19',
          recordedAt: at,
          values: { dose: 1 },
          updatedAt: 5,
          extra: 'kept',
        }),
        rec(2, { definitionId: 'usr_mag', isoDate: '2026-05-18', values: { dose: 2 } }),
        rec(3, { definitionId: '__proto__', isoDate: '2026-05-17', recordedAt: 'later' }),
        rec(4, { definitionId: 'usr_mag', isoDate: '2026-5-19' }),
        rec(5, { definitionId: 'magnesium', isoDate: '2026-05-16' }),
      ]);
      const reader = createMcpReader(s.client);
      const { rows, definitions } = (await reader.listLogEntries({})).result;
      assert.deepEqual(
        rows.map((r) => r.id),
        [1, 2, 3, 5],
      );
      assert.deepEqual(rows[0], {
        id: 1,
        definitionId: 'usr_mag',
        isoDate: '2026-05-19',
        recordedAt: at,
        values: { dose: 1 },
        updatedAt: 5,
        extra: 'kept',
        source: null,
        createdAt: null,
        recordedAtTz: '2026-05-19T20:30:00+02:00',
        definitionLabel: 'Magnesium',
      });
      assert.equal(rows[2]!.recordedAt, null);
      assert.equal(rows[3]!.definitionLabel, null);
      assert.deepEqual(Object.keys(definitions), ['usr_mag', '__proto__']);
      assert.ok(Object.hasOwn(definitions, '__proto__'));
      assert.equal(definitions.usr_mag!.fields?.[0]?.unit, 'mg');

      const filtered = (
        await reader.listLogEntries({
          definitionId: 'usr_mag',
          isoDateTo: '2026-05-18',
        })
      ).result;
      assert.deepEqual(
        filtered.rows.map((r) => r.id),
        [2],
      );
    } finally {
      s.close();
    }
  });

  it('returns the profile, the timezones and the preferences view', async () => {
    await put(store, 'user_profile', [
      rec(1, {
        name: 'Ada',
        unitsMeasurement: 'imperial',
        scoreDisplayMode: 'wording',
        pinnedMetrics: '["rhr"]',
      }),
    ]);
    await withZones(store);
    const reader = createMcpReader(store.client);
    assert.deepEqual((await reader.getUserProfile()).result.profile?.pinnedMetrics, '["rhr"]');
    const zones = (await reader.listUserTimezones({ since: DST })).result;
    assert.deepEqual(
      zones.rows.map((r) => r.id),
      [2],
    );
    const view = (await reader.getUserPreferences()).result;
    assert.equal(view.synced, true);
    assert.equal(view.preferences.units.measurement, 'imperial');
    assert.deepEqual(view.preferences.pinnedMetrics, ['rhr']);
    assert.equal('rawUnits' in view.preferences, false);
    assert.match(view.instructions, /never the numeric value/);
  });

  /** The computation stamp of a week: Monday 03:00 UTC. */
  const stamp = (week: string) => Date.parse(`${week}T03:00:00Z`);

  it('lists Assessment snapshots newest first with their metrics nested', async () => {
    const s = await createTestStore();
    try {
      const weeks = ['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07'];
      await put(
        s,
        'assessment_snapshots',
        weeks.map((w, i) =>
          rec(w, {
            weekStartIsoDate: w,
            computedAtUtc: stamp(w),
            score: 1 + i / 10,
            calibrating: i === 0 ? 1 : 0,
          }),
        ),
      );
      const anchors = { mLow: 78, zLow: 64, pLow: 52, pHigh: null, zHigh: null, mHigh: null };
      await put(
        s,
        'assessment_metrics',
        weeks.flatMap((w) => [
          rec(`steps:${w}`, {
            weekStartIsoDate: w,
            computedAtUtc: stamp(w),
            metricKey: 'steps',
            ratingLong: 1,
          }),
          rec(`rhr:${w}`, {
            weekStartIsoDate: w,
            computedAtUtc: stamp(w),
            metricKey: 'rhr',
            ratingLong: 2,
            anchors: w === '2026-12-07' ? JSON.stringify(anchors) : anchors,
          }),
        ]),
      );
      const reader = createMcpReader(s.client);

      const all = (await reader.listAssessments({})).result.rows;
      assert.deepEqual(
        all.map((r) => r.weekStartIsoDate),
        [...weeks].reverse(),
      );
      assert.equal(all[3]!.calibrating, true);
      assert.equal(all[0]!.calibrating, false);
      const newest = all[0]!.metrics as Record<string, unknown>[];
      assert.deepEqual(
        newest.map((m) => m.id),
        ['rhr:2026-12-07', 'steps:2026-12-07'],
      );
      // The references (anchors and their citation) stay off unless asked for.
      assert.equal('anchors' in newest[0]!, false);
      assert.equal('source' in newest[0]!, false);
      const withRefs = (await reader.listAssessments({ includeReferences: true })).result.rows;
      // Anchors the app sent as text arrive as an object.
      assert.deepEqual((withRefs[0]!.metrics as Record<string, unknown>[])[0]!.anchors, anchors);

      const onlySteps = (await reader.listAssessments({ metric: ['steps', 'steps'] })).result.rows;
      assert.deepEqual(
        (onlySteps[0]!.metrics as Record<string, unknown>[]).map((m) => m.id),
        ['steps:2026-12-07'],
      );

      const page = (
        await reader.listAssessments({ from: '2026-11-23', to: '2026-12-07', limit: 2 })
      ).result.rows;
      assert.deepEqual(
        page.map((r) => r.weekStartIsoDate),
        ['2026-12-07', '2026-11-30'],
      );
      assert.equal((page[1]!.metrics as unknown[]).length, 2);

      const bare = (await reader.listAssessments({ to: '2026-11-23', includeMetrics: false }))
        .result.rows;
      assert.deepEqual(
        bare.map((r) => r.weekStartIsoDate),
        ['2026-11-23', '2026-11-16'],
      );
      assert.equal('metrics' in bare[0]!, false);
    } finally {
      s.close();
    }
  });

  it('nests only the metric rows of the snapshot computation', async () => {
    const s = await createTestStore();
    try {
      const week = '2026-12-07';
      const before = stamp(week);
      const after = before + 3_600_000;
      // A recompute whose snapshot arrived but whose metrics did not yet:
      // rhr still carries the earlier stamp, steps is already the new one.
      await put(s, 'assessment_snapshots', [
        rec(week, { weekStartIsoDate: week, computedAtUtc: after, score: 2.4 }),
        rec('2026-11-30', { weekStartIsoDate: '2026-11-30', score: 1 }),
      ]);
      await put(s, 'assessment_metrics', [
        rec(`rhr:${week}`, { weekStartIsoDate: week, metricKey: 'rhr', computedAtUtc: before }),
        rec(`steps:${week}`, { weekStartIsoDate: week, metricKey: 'steps', computedAtUtc: after }),
        rec(`vo2max:${week}`, { weekStartIsoDate: week, metricKey: 'vo2max' }),
        rec('rhr:2026-11-30', { weekStartIsoDate: '2026-11-30', metricKey: 'rhr' }),
      ]);
      const rows = (await createMcpReader(s.client).listAssessments({})).result.rows;
      assert.deepEqual(
        (rows[0]!.metrics as Record<string, unknown>[]).map((m) => m.id),
        [`steps:${week}`],
      );
      // A snapshot without a stamp pairs with nothing, an unstamped row included.
      assert.deepEqual(rows[1]!.metrics, []);
    } finally {
      s.close();
    }
  });

  it('presents Assessment anchors as an object or null, never as text, a scalar or an array', async () => {
    const s = await createTestStore();
    try {
      const week = '2026-12-07';
      const computedAtUtc = stamp(week);
      const anchors = { mLow: 78, zLow: 64, pLow: 52, extra: 'kept' };
      const cases: [key: string, anchors: unknown, expected: unknown][] = [
        ['a_object', anchors, anchors],
        ['b_text', JSON.stringify(anchors), anchors],
        ['c_malformed', '{"mLow": 78,', null],
        ['d_scalar_text', '42', null],
        ['e_array_text', '[1,2]', null],
        ['f_string_text', '"anchors"', null],
        ['g_number', 42, null],
        ['h_array', [1, 2], null],
        ['i_null', null, null],
      ];
      await put(s, 'assessment_snapshots', [
        rec(week, { weekStartIsoDate: week, computedAtUtc, score: 1 }),
      ]);
      await put(
        s,
        'assessment_metrics',
        cases.map(([metricKey, a]) =>
          rec(`${metricKey}:${week}`, {
            weekStartIsoDate: week,
            computedAtUtc,
            metricKey,
            anchors: a,
          }),
        ),
      );
      const [row] = (await createMcpReader(s.client).listAssessments({ includeReferences: true }))
        .result.rows;
      const metrics = row!.metrics as Record<string, unknown>[];
      assert.deepEqual(
        metrics.map((m) => [m.metricKey, m.anchors]),
        cases.map(([metricKey, , expected]) => [metricKey, expected]),
      );
    } finally {
      s.close();
    }
  });

  it('caps the Assessment page at 52 with the metrics, 200 without, and defaults to 26', async () => {
    const s = await createTestStore();
    try {
      const day = (i: number) => new Date(Date.UTC(2020, 0, 6) + i * 7 * 86_400_000);
      const iso = (i: number) => day(i).toISOString().slice(0, 10);
      await put(
        s,
        'assessment_snapshots',
        Array.from({ length: 210 }, (_, i) => rec(iso(i), { weekStartIsoDate: iso(i) })),
      );
      const reader = createMcpReader(s.client);
      assert.equal((await reader.listAssessments({})).result.rows.length, 26);
      assert.equal((await reader.listAssessments({ limit: 500 })).result.rows.length, 52);
      assert.equal(
        (await reader.listAssessments({ limit: 500, includeMetrics: false })).result.rows.length,
        200,
      );
    } finally {
      s.close();
    }
  });

  it('returns no rows for an unknown collection', async () => {
    const read = await createMcpReader(store.client).queryCollection({ collection: 'nope' });
    assert.deepEqual(read.result, { rows: [] });
    assert.equal(isMcpRead(read), true);
  });

  it('returns each result with the preferences its own read saw', async () => {
    const s = await createTestStore();
    try {
      await put(s, 'user_profile', [rec(1, { scoreDisplayMode: 'hide', language: 'de' })]);
      await put(s, 'daily_metrics', [
        metric(1, DAY, 'ready_score', 70),
        metric(2, DAY, 'steps', 8000),
      ]);
      const reader = createMcpReader(s.client);
      const hidden = await reader.listDailyMetrics({});
      assert.equal(hidden.preferences.scoreDisplayMode, 'hide');
      assert.equal(hidden.preferences.language, 'de');
      assert.deepEqual(
        hidden.result.rows.map((r) => r.id),
        [2],
      );

      await put(s, 'user_profile', [rec(1, { scoreDisplayMode: 'numbers' }, 2)]);
      const shown = await reader.listDailyMetrics({});
      assert.equal(shown.preferences.scoreDisplayMode, 'numbers');
      assert.deepEqual(shown.result.rows.map((r) => r.id).sort(), [1, 2]);

      for (const read of [
        await reader.getUserProfile(),
        await reader.getUserPreferences(),
        await reader.listUserTimezones({}),
        await reader.listSleepSessions({}),
        await reader.getActivity({ id: 1 }),
      ]) {
        assert.equal(isMcpRead(read), true);
        assert.equal(read.preferences.scoreDisplayMode, 'numbers');
      }
      assert.equal(isMcpRead({ result: [], preferences: shown.preferences }), false);
      assert.equal(isMcpRead(null), false);
    } finally {
      s.close();
    }
  });
});

/** MCP on Zyke Cloud reads stores the REST API never opened, so without the change feed. */
describe('createMcpReader on a store without the change feed', () => {
  let dir: string;
  let client: Client;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'data-api-mcp-'));
    client = createClient({ url: `file:${join(dir, 'store.db')}` });
    await client.execute(
      'CREATE TABLE records (collection text NOT NULL, id blob NOT NULL, updated_at integer NOT NULL, ' +
        'payload_version integer DEFAULT 1 NOT NULL, payload text NOT NULL, attachment text, ' +
        'synced_at integer DEFAULT 0 NOT NULL, PRIMARY KEY (collection, id))',
    );
    await pushRecords(client, 'daily_metrics', [metric(1, DAY, 'steps', 1)]);
    await pushRecords(client, 'user_profile', [rec(1, { language: 'de' })]);
  });

  after(() => {
    client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads every tool and the preferences', async () => {
    const reader = createMcpReader(client as SqlClient);
    assert.equal((await reader.listDailyMetrics({})).result.rows.length, 1);
    assert.equal((await reader.listSleepSessions({})).result.rows.length, 0);
    assert.equal((await reader.listAssessments({})).result.rows.length, 0);
    assert.equal((await loadUserPreferences(client)).language, 'de');
  });
});
