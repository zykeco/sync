import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSyncClient, SyncClientError, type SyncProgressEvent } from '../src/index.js';
import {
  sampleDailyMetric,
  sampleSleepSession,
  sampleWeeklyMetric,
  startTestServer,
  type TestServer,
} from './server.js';

describe('createSyncClient', () => {
  let srv: TestServer;

  beforeEach(async () => {
    srv = await startTestServer();
  });
  afterEach(async () => {
    await srv.close();
  });

  it('handshake-only sync with empty data transitions verifying → authenticating → ready', async () => {
    const client = createSyncClient();
    const events: SyncProgressEvent[] = [];
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: {},
      onProgress: (e) => events.push(e),
    });

    expect(client.state).toBe('ready');
    const emptyMap = {
      dailyMetrics: [],
      weeklyMetrics: [],
      sleepSessions: [],
      userTimezones: [],
      userProfile: [],
      dailyStressBurden: [],
      heartRateMinute: [],
      hrZoneHistory: [],
      activities: [],
      activityHeartRate: [],
    };
    expect(result.stored).toEqual(emptyMap);
    expect(result.deleted).toEqual(emptyMap);
    expect(events.map((e) => e.phase)).toEqual(['verifying', 'authenticating', 'done']);

    // auth probe is one empty batch; no rows written
    expect(srv.store.dailyMetrics).toHaveLength(0);
    expect(srv.store.weeklyMetrics).toHaveLength(0);
    expect(srv.store.sleepSessions).toHaveLength(0);
  });

  it('single-namespace push writes to server and returns stored ids', async () => {
    const client = createSyncClient();
    const row = sampleDailyMetric();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { dailyMetrics: [row] },
    });

    expect(result.stored.dailyMetrics).toEqual([row.id]);
    expect(srv.store.dailyMetrics).toHaveLength(1);
    expect(srv.store.dailyMetrics[0]).toMatchObject({
      id: row.id,
      isoDate: row.isoDate,
      metricKey: row.metricKey,
      value: row.value,
    });
  });

  it('multi-namespace fan-out writes all in parallel', async () => {
    const client = createSyncClient();
    const dm = sampleDailyMetric();
    const ss = sampleSleepSession();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { dailyMetrics: [dm], sleepSessions: [ss] },
    });

    expect(result.stored.dailyMetrics).toEqual([dm.id]);
    expect(result.stored.sleepSessions).toEqual([ss.id]);
    expect(result.stored.weeklyMetrics).toEqual([]);
  });

  it('short-circuits setup/auth on repeat call with same url+secret', async () => {
    const client = createSyncClient();
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: {} });

    const events2: SyncProgressEvent[] = [];
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { dailyMetrics: [sampleDailyMetric()] },
      onProgress: (e) => events2.push(e),
    });

    expect(events2.map((e) => e.phase)).not.toContain('verifying');
    expect(events2.map((e) => e.phase)).not.toContain('authenticating');
    expect(events2.map((e) => e.phase)).toContain('done');
  });

  it('re-runs handshake when url changes', async () => {
    const other = await startTestServer({ writeSecret: srv.writeSecret });
    try {
      const client = createSyncClient();
      await client.sync({ url: srv.url, secret: srv.writeSecret, data: {} });

      const events: SyncProgressEvent[] = [];
      await client.sync({
        url: other.url,
        secret: srv.writeSecret,
        data: {},
        onProgress: (e) => events.push(e),
      });
      expect(events.map((e) => e.phase)).toContain('verifying');
      expect(events.map((e) => e.phase)).toContain('authenticating');
    } finally {
      await other.close();
    }
  });

  it('wrong secret → SyncClientError code=unauthorized, status=401, state=error', async () => {
    const client = createSyncClient();
    await expect(client.sync({ url: srv.url, secret: 'nope', data: {} })).rejects.toMatchObject({
      code: 'unauthorized',
      status: 401,
    });
    expect(client.state).toBe('error');
    const err = await client.sync({ url: srv.url, secret: 'nope', data: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(SyncClientError);
  });

  it('concurrent sync() calls are serialized', async () => {
    const slow = await startTestServer({ batchDelayMs: 50 });
    try {
      const client = createSyncClient();
      await client.sync({ url: slow.url, secret: slow.writeSecret, data: {} });

      const a = client.sync({
        url: slow.url,
        secret: slow.writeSecret,
        data: { dailyMetrics: [sampleDailyMetric({ isoDate: '2026-05-15' })] },
      });
      const b = client.sync({
        url: slow.url,
        secret: slow.writeSecret,
        data: { dailyMetrics: [sampleDailyMetric({ isoDate: '2026-05-16' })] },
      });

      await Promise.all([a, b]);

      // 1 auth probe (warmup) + 2 data pushes
      const batchReqs = slow.requests.filter((r) => r.path.endsWith('/daily-metrics/batch'));
      expect(batchReqs).toHaveLength(3);
      expect(slow.store.dailyMetrics).toHaveLength(2);
    } finally {
      await slow.close();
    }
  });

  it('sleep session LWW: older updatedAt does not overwrite newer row', async () => {
    const client = createSyncClient();
    const newer = sampleSleepSession({ id: 9001, updatedAt: 2000 });
    const older = sampleSleepSession({ id: 9001, updatedAt: 1000 });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleepSessions: [newer] } });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleepSessions: [older] } });
    expect(srv.store.sleepSessions).toHaveLength(1);
    expect(srv.store.sleepSessions[0]!.updatedAt).toBe(2000);
  });

  it('weekly metric round-trips with stored ids', async () => {
    const client = createSyncClient();
    const row = sampleWeeklyMetric();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { weeklyMetrics: [row] },
    });
    expect(result.stored.weeklyMetrics).toEqual([row.id]);
    expect(srv.store.weeklyMetrics).toHaveLength(1);
  });

  it('deletions run before upserts and echo ids', async () => {
    const client = createSyncClient();
    // seed
    const seedA = sampleDailyMetric({ id: 100, isoDate: '2026-05-10', metricKey: 'a' });
    const seedB = sampleDailyMetric({ id: 101, isoDate: '2026-05-10', metricKey: 'b' });
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { dailyMetrics: [seedA, seedB] },
    });

    // delete seedA, push new row in same call
    const newRow = sampleDailyMetric({ id: 102, isoDate: '2026-05-11', metricKey: 'c' });
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { dailyMetrics: [newRow] },
      deletions: { dailyMetrics: [100] },
    });

    expect(result.deleted.dailyMetrics).toEqual([100]);
    expect(result.stored.dailyMetrics).toEqual([102]);
    expect(srv.store.dailyMetrics.map((r) => r.id).sort()).toEqual([101, 102]);

    // verify delete request preceded batch request in the recorded log
    const ops = srv.requests
      .filter((r) => r.method === 'POST' && r.path.startsWith('/v1/sync/daily-metrics'))
      .map((r) => r.path);
    const lastDelete = ops.lastIndexOf('/v1/sync/daily-metrics/delete');
    const lastBatch = ops.lastIndexOf('/v1/sync/daily-metrics/batch');
    expect(lastDelete).toBeGreaterThanOrEqual(0);
    expect(lastBatch).toBeGreaterThan(lastDelete);
  });

  it('setDefaultOptions validates and lets sync/wipe omit url+secret', async () => {
    const client = createSyncClient();
    await client.setDefaultOptions({ url: srv.url, secret: srv.writeSecret });
    expect(client.defaults.url).toBe(srv.url);

    const row = sampleDailyMetric();
    const result = await client.sync({ data: { dailyMetrics: [row] } });
    expect(result.stored.dailyMetrics).toEqual([row.id]);

    const wipeResult = await client.wipe();
    expect(wipeResult.wiped.dailyMetrics).toBe(1);
  });

  it('setDefaultOptions throws on bad credentials and does not commit defaults', async () => {
    const client = createSyncClient();
    await expect(client.setDefaultOptions({ url: srv.url, secret: 'nope' })).rejects.toMatchObject({
      code: 'unauthorized',
      status: 401,
    });
    expect(client.defaults.url).toBeNull();
    // sync without url/secret still errors
    await expect(client.sync({ data: {} })).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('call-site options override defaults', async () => {
    const other = await startTestServer({ writeSecret: srv.writeSecret });
    try {
      const client = createSyncClient();
      await client.setDefaultOptions({ url: srv.url, secret: srv.writeSecret });
      const row = sampleDailyMetric();
      await client.sync({ url: other.url, data: { dailyMetrics: [row] } });
      expect(other.store.dailyMetrics).toHaveLength(1);
      expect(srv.store.dailyMetrics).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('wipe deletes every row across all namespaces', async () => {
    const client = createSyncClient();
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: {
        dailyMetrics: [sampleDailyMetric(), sampleDailyMetric()],
        weeklyMetrics: [sampleWeeklyMetric()],
        sleepSessions: [sampleSleepSession(), sampleSleepSession(), sampleSleepSession()],
      },
    });
    expect(srv.store.dailyMetrics.length).toBe(2);

    const result = await client.wipe({ url: srv.url, secret: srv.writeSecret });
    expect(result.wiped).toEqual({
      dailyMetrics: 2,
      weeklyMetrics: 1,
      sleepSessions: 3,
      userTimezones: 0,
      userProfile: 0,
      dailyStressBurden: 0,
      heartRateMinute: 0,
      hrZoneHistory: 0,
      activities: 0,
      activityHeartRate: 0,
    });
    expect(srv.store.dailyMetrics).toHaveLength(0);
    expect(srv.store.weeklyMetrics).toHaveLength(0);
    expect(srv.store.sleepSessions).toHaveLength(0);
  });

  it('wipe rejects without write secret', async () => {
    const client = createSyncClient();
    await expect(client.wipe({ url: srv.url, secret: 'nope' })).rejects.toMatchObject({
      code: 'unauthorized',
      status: 401,
    });
  });

  it('deleting a non-existent id is silently ok', async () => {
    const client = createSyncClient();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      deletions: { dailyMetrics: [99999], sleepSessions: [99998] },
    });
    expect(result.deleted.dailyMetrics).toEqual([99999]);
    expect(result.deleted.sleepSessions).toEqual([99998]);
  });
});
