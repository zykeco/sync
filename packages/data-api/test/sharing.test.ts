import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  accessOfGroups,
  accessOfManifest,
  COLLECTIONS,
  FULL_ACCESS,
  metricKeyGroup,
  SHARE_EVERYTHING,
  SHARING_GROUPS,
  SHARING_RULES,
  type RecordWrite,
  type SharingManifest,
} from '@zykeco/sync-protocol';

import {
  ApiError,
  createMcpReader,
  MCP_TOOL_GROUPS,
  mcpQueryCollections,
  mcpToolVisible,
  readAccessOf,
  readChanges,
  renderSharingInstructions,
} from '../src/index.js';
import { TEN_TIMES_DAILY_METRICS } from '../src/read/app-scale.js';
import { canonicalMetricKey, metricKeyAliases } from '../src/read/metric-keys.js';
import { METRIC_VALUE_TYPE_OVERRIDES } from '../src/read/metric-types.js';
import { createTestStore, pushRecords, type TestStore } from './harness.js';

const custom = (...groups: string[]): SharingManifest =>
  ({ v: 1, mode: 'custom', groups }) as SharingManifest;

const rec = (id: number | string, payload: Record<string, unknown>, attachment?: unknown) =>
  ({
    id,
    updatedAt: 1,
    payloadVersion: 1,
    payload,
    ...(attachment === undefined ? {} : { attachment }),
  }) as RecordWrite;

describe('metric keys and sharing groups', () => {
  /**
   * Keys the read layer knows by name that no sharing group claims, each with
   * the reason. Records with these keys are read only by a reader with full
   * access (everything shared, `data:read`).
   */
  const UNGROUPED: Record<string, string> = {
    total_calories: 'a legacy spelling; the apps write `calories` and `active_calories`',
    vo2_max: 'a legacy spelling; the apps write `vo2max`',
    weight: 'an `instant_metrics` kind (group `body` by collection), not a daily or weekly key',
    height: 'an `instant_metrics` kind (group `body` by collection), not a daily or weekly key',
  };

  it('gives every key the read layer names, and every Load alias, a group or a reason', () => {
    const keys = new Set<string>([
      ...Object.keys(METRIC_VALUE_TYPE_OVERRIDES),
      ...TEN_TIMES_DAILY_METRICS,
      ...Object.keys(SHARING_RULES.metricKeys.keys),
    ]);
    for (const key of [...keys]) for (const alias of metricKeyAliases(key)) keys.add(alias);
    for (const key of keys) {
      const group = metricKeyGroup(key);
      if (Object.hasOwn(UNGROUPED, key)) {
        assert.equal(group, null, `${key} is listed as ungrouped but has the group ${group}`);
        continue;
      }
      assert.notEqual(group, null, `${key} has no sharing group`);
      for (const suffix of SHARING_RULES.metricKeys.baselineSuffixes) {
        assert.equal(metricKeyGroup(key + suffix), group, `${key}${suffix}`);
      }
    }
  });

  it('puts both spellings of every Load key in the same group', () => {
    for (const key of ['load_score', 'load_target', 'load_cardio', 'load_movement', 'load_x_7d']) {
      const [current, legacy] = metricKeyAliases(key);
      assert.equal(canonicalMetricKey(legacy!), current);
      assert.equal(metricKeyGroup(current!), metricKeyGroup(legacy!), key);
      assert.equal(metricKeyGroup(current!), 'scores');
    }
  });
});

describe('readAccessOf', () => {
  it('intersects the manifest with the scopes', () => {
    const a = readAccessOf(custom('sleep', 'stress'), ['data:read:sleep', 'data:read:heart'])!;
    assert.equal(a.effective.all, false);
    assert.deepEqual([...(a.effective.all ? [] : a.effective.groups)].sort(), ['basics', 'sleep']);
    assert.equal(readAccessOf(SHARE_EVERYTHING, ['data:read'])!.effective.all, true);
    assert.equal(readAccessOf(SHARE_EVERYTHING, ['webhooks:read']), null);
  });
});

describe('MCP tools and sharing', () => {
  const TOOLS = [
    'query_collection',
    'list_user_timezones',
    'get_user_profile',
    'get_user_preferences',
    'list_daily_metrics',
    'list_weekly_metrics',
    'list_daily_stress_burden',
    'list_heart_rate_minute',
    'list_spo2_readings',
    'list_sleep_sessions',
    'list_hr_zone_history',
    'list_activities',
    'get_activity',
    'list_log_entries',
    'list_assessments',
  ];

  it('maps every tool both servers name to the groups it reads', () => {
    assert.deepEqual(Object.keys(MCP_TOOL_GROUPS).sort(), [...TOOLS].sort());
    for (const groups of Object.values(MCP_TOOL_GROUPS)) {
      assert.ok(groups.length > 0);
      for (const g of groups) assert.ok(SHARING_GROUPS.includes(g));
    }
    // By the records' own group, not the embedded ones.
    assert.deepEqual(MCP_TOOL_GROUPS.list_sleep_sessions, ['sleep']);
  });

  it('hides a tool whose groups are all withheld, never a basics tool', () => {
    const stressOnly = accessOfGroups(['stress']);
    assert.equal(mcpToolVisible('list_sleep_sessions', stressOnly), false);
    assert.equal(mcpToolVisible('list_daily_stress_burden', stressOnly), true);
    assert.equal(mcpToolVisible('list_daily_metrics', stressOnly), true);
    assert.equal(mcpToolVisible('list_assessments', stressOnly), false);
    assert.equal(mcpToolVisible('get_user_profile', accessOfGroups([])), true);
    assert.equal(mcpToolVisible('query_collection', accessOfGroups([])), true);
    assert.equal(mcpToolVisible('a_server_tool', accessOfGroups([])), true);
    for (const tool of TOOLS) assert.equal(mcpToolVisible(tool, FULL_ACCESS), true);
  });

  it('lists the collections query_collection accepts', () => {
    assert.deepEqual(mcpQueryCollections(FULL_ACCESS), [...COLLECTIONS]);
    const sleep = mcpQueryCollections(accessOfGroups(['sleep']));
    assert.ok(sleep.includes('sleep_sessions'));
    assert.ok(sleep.includes('daily_metrics'));
    assert.ok(sleep.includes('user_profile'));
    assert.ok(!sleep.includes('daily_stress_burden'));
    const assessment = mcpQueryCollections(accessOfGroups(['assessment']));
    assert.ok(!assessment.includes('daily_metrics'));
    assert.ok(assessment.includes('assessment_snapshots'));
  });

  it('renders instructions only when something is withheld', () => {
    assert.equal(renderSharingInstructions(SHARE_EVERYTHING, FULL_ACCESS), null);
    const manifest = custom('sleep', 'stress');
    const text = renderSharingInstructions(manifest, accessOfGroups(['sleep']))!;
    assert.match(text, /Readable: basics .*; sleep\./);
    assert.match(text, /Not shared by the user: .*heart/);
    assert.match(text, /not granted to this connection: stress\./);
    assert.match(text, /not shared/);
    assert.doesNotMatch(text, /[\u2013\u2014]/);
    const all = renderSharingInstructions(manifest, accessOfManifest(manifest))!;
    assert.doesNotMatch(all, /not granted to this connection:/);
  });
});

describe('createMcpReader with an access', () => {
  async function seeded(): Promise<TestStore> {
    const s = await createTestStore();
    await pushRecords(s.client, 'user_profile', [
      rec(1, { name: 'Ada', customLogDefinitions: '[]', scoreDisplayMode: 'numbers' }),
    ]);
    await pushRecords(s.client, 'sleep_sessions', [
      rec('n1', { isoDate: '2026-12-01', sleepMeanStress: 30, sleepScore: 80 }),
    ]);
    await pushRecords(s.client, 'activities', [
      rec('a1', { startedAtUtc: 5, loadScore: 50 }, { samples: [60, 61] }),
    ]);
    await pushRecords(s.client, 'daily_metrics', [
      rec('rhr:2026-12-01', { isoDate: '2026-12-01', metricKey: 'rhr', value: 50 }),
      rec('stress_level:2026-12-01', {
        isoDate: '2026-12-01',
        metricKey: 'stress_level',
        value: 3,
      }),
    ]);
    await pushRecords(s.client, 'daily_stress_burden', [rec('d1', { isoDate: '2026-12-01' })]);
    return s;
  }

  it('reads everything with the default access, as before', async () => {
    const s = await seeded();
    try {
      const reader = createMcpReader(s.client);
      const sessions = (await reader.listSleepSessions({})).result;
      assert.equal(sessions.withheld, undefined);
      assert.equal((sessions.rows[0]!.payload as Record<string, unknown>).sleepMeanStress, 30);
      assert.equal((await reader.listDailyMetrics({})).result.rows.length, 2);
      const prefs = (await reader.getUserPreferences()).result;
      assert.equal('sharing' in prefs, false);
    } finally {
      s.close();
    }
  });

  it('applies rows and fields on every method', async () => {
    const s = await seeded();
    try {
      const manifest = custom('sleep', 'activity', 'heart');
      const reader = createMcpReader(s.client, {
        access: accessOfGroups(['sleep', 'activity']),
        manifest,
      });
      const sessions = (await reader.listSleepSessions({})).result;
      const payload = sessions.rows[0]!.payload as Record<string, unknown>;
      assert.equal(payload.sleepMeanStress, null);
      assert.equal(payload.sleepScore, null);
      assert.deepEqual(sessions.withheld, ['scores', 'stress']);

      const activity = (await reader.getActivity({ id: 'a1' })).result.activity!;
      assert.equal(activity.loadScore, null);
      assert.equal(activity.attachment, null);
      const activities = (await reader.listActivities({})).result;
      assert.deepEqual(activities.withheld, ['scores', 'heart_rate_minute']);

      const metrics = (await reader.listDailyMetrics({})).result;
      assert.deepEqual(metrics.rows, []);
      assert.ok(metrics.withheld?.includes('heart'));

      await assert.rejects(
        reader.listDailyStressBurden({}),
        (e: unknown) => e instanceof ApiError && e.status === 403 && e.code === 'not_shared',
      );
      await assert.rejects(reader.listLogEntries({}), ApiError);
      await assert.rejects(reader.listAssessments({}), ApiError);
      await assert.rejects(reader.listHeartRateMinute({}), ApiError);
      await assert.rejects(
        reader.queryCollection({ collection: 'daily_stress_burden' }),
        (e: unknown) => e instanceof ApiError && e.code === 'not_shared',
      );

      const queried = (
        await reader.queryCollection({
          collection: 'sleep_sessions',
          filters: [{ key: 'sleepMeanStress', op: 'gt', value: 0 }],
        })
      ).result;
      assert.deepEqual(queried.rows, []);
      const all = (await reader.queryCollection({ collection: 'sleep_sessions' })).result;
      assert.equal(all.rows[0]!.sleepMeanStress, null);
      assert.deepEqual(all.withheld, ['scores', 'stress']);
      // A metric collection is read while some key group is readable.
      assert.deepEqual(
        (await reader.queryCollection({ collection: 'daily_metrics' })).result.rows,
        [],
      );
      const assessmentOnly = createMcpReader(s.client, { access: accessOfGroups(['assessment']) });
      await assert.rejects(
        assessmentOnly.queryCollection({ collection: 'daily_metrics' }),
        (e: unknown) => e instanceof ApiError && e.code === 'not_shared',
      );

      const profile = (await reader.getUserProfile()).result;
      assert.equal(profile.profile!.name, 'Ada');
      assert.equal(profile.profile!.customLogDefinitions, null);
      assert.ok(profile.withheld?.includes('logs'));

      const prefs = (await reader.getUserPreferences()).result;
      const heart = prefs.sharing!.groups.find((g) => g.id === 'heart')!;
      assert.deepEqual([heart.shared, heart.accessible], [true, false]);
      assert.equal(prefs.sharing!.mode, 'custom');
    } finally {
      s.close();
    }
  });

  it('keeps both Load spellings together under a metric key filter', async () => {
    const s = await createTestStore();
    try {
      await pushRecords(s.client, 'daily_metrics', [
        rec('body_load_score:2026-12-01', {
          isoDate: '2026-12-01',
          metricKey: 'body_load_score',
          value: 40,
        }),
        rec('load_score:2026-12-02', { isoDate: '2026-12-02', metricKey: 'load_score', value: 45 }),
      ]);
      const scores = createMcpReader(s.client, { access: accessOfGroups(['scores']) });
      const rows = (await scores.listDailyMetrics({ metricKey: 'load_score' })).result.rows;
      assert.deepEqual(rows.map((r) => r.id).sort(), [
        'body_load_score:2026-12-01',
        'load_score:2026-12-02',
      ]);
      const heart = createMcpReader(s.client, { access: accessOfGroups(['heart']) });
      assert.deepEqual(
        (await heart.listDailyMetrics({ metricKey: 'body_load_score' })).result.rows,
        [],
      );
    } finally {
      s.close();
    }
  });
});

describe('the change feed and deletions under sharing', () => {
  const feedOf = async (s: TestStore, access = FULL_ACCESS) =>
    (await readChanges(s.client, { limit: 100 }, access)).data
      .filter((c) => c.op === 'delete')
      .map((c) => c.id);

  it("tells a scoped reader the deletions of its groups' rows by the key their tombstone kept", async () => {
    const s = await createTestStore();
    try {
      // Rows of the deprecated old app: an integer id, the key only in the payload.
      await pushRecords(s.client, 'daily_metrics', [
        rec(5, { isoDate: '2026-12-01', metricKey: 'stress_level', value: 3 }),
        rec(6, { isoDate: '2026-12-01', metricKey: 'rhr', value: 50 }),
        rec(7, { isoDate: '2026-12-01', metricKey: 'no_such_metric', value: 1 }),
      ]);
      await s.client.execute("DELETE FROM records WHERE collection = 'daily_metrics'");
      assert.deepEqual(await feedOf(s, accessOfGroups(['stress'])), [5]);
      assert.deepEqual(await feedOf(s, accessOfGroups(['heart'])), [6]);
      // Every group known today is not full access: a row of no group stays with it.
      assert.deepEqual(await feedOf(s, accessOfManifest(custom(...SHARING_GROUPS))), [5, 6]);
      assert.deepEqual(await feedOf(s), [5, 6, 7]);
    } finally {
      s.close();
    }
  });

  it("tells a scoped reader the old app's upserts of its groups by their payload key, without records", async () => {
    const s = await createTestStore();
    try {
      await pushRecords(s.client, 'daily_metrics', [
        rec(5, { isoDate: '2026-12-01', metricKey: 'stress_level', value: 3 }),
        rec(6, { isoDate: '2026-12-01', metricKey: 'rhr', value: 50 }),
      ]);
      const upserts = async (access = FULL_ACCESS) =>
        (await readChanges(s.client, { limit: 100 }, access)).data.filter((c) => c.op === 'upsert');
      const stress = await upserts(accessOfGroups(['stress']));
      assert.deepEqual(
        stress.map((c) => c.id),
        [5],
      );
      // Thin: no record, and the key that classified the row is not part of the answer.
      assert.deepEqual(Object.keys(stress[0]!).sort(), [
        'changeSeq',
        'collection',
        'id',
        'op',
        'updatedAt',
      ]);
      assert.deepEqual(
        (await upserts(accessOfGroups(['heart']))).map((c) => c.id),
        [6],
      );
      assert.deepEqual(
        (await upserts()).map((c) => c.id),
        [5, 6],
      );
    } finally {
      s.close();
    }
  });

  it('never tells a scoped reader a deletion whose group a tombstone from before the key cannot name', async () => {
    const s = await createTestStore();
    try {
      // Tombstones written before the change feed kept keys (version 1).
      await s.client.batch(
        [
          { sql: "UPDATE store_meta SET value = 2 WHERE key = 'change_seq'", args: [] },
          {
            sql:
              'INSERT INTO record_tombstones (collection, id, change_seq, deleted_at, metric_key) ' +
              "VALUES ('daily_metrics', 5, 1, 0, NULL), ('daily_metrics', 'stress_level:2026-12-01', 2, 0, NULL)",
            args: [],
          },
        ],
        'write',
      );
      assert.deepEqual(await feedOf(s, accessOfGroups(['stress'])), ['stress_level:2026-12-01']);
      assert.deepEqual(await feedOf(s, accessOfGroups(['heart'])), []);
      assert.deepEqual(await feedOf(s), [5, 'stress_level:2026-12-01']);
    } finally {
      s.close();
    }
  });
});
