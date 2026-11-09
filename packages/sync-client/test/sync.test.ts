import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSyncClient, SyncClientError, type SyncProgressEvent } from '../src/index.js';
import {
  sampleActivity,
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
    // Only collections that were pushed appear in the result maps.
    expect(result.stored).toEqual({});
    expect(result.deleted).toEqual({});
    expect(events.map((e) => e.phase)).toEqual(['verifying', 'authenticating', 'done']);

    // auth probe is one empty batch; no rows written
    expect(srv.store.daily_metrics ?? []).toHaveLength(0);
  });

  it('single-collection push writes to server and returns stored ids', async () => {
    const client = createSyncClient();
    const row = sampleDailyMetric();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { daily_metrics: [row] },
    });

    expect(result.stored.daily_metrics).toEqual([row.id]);
    expect(srv.store.daily_metrics).toHaveLength(1);
    expect(srv.store.daily_metrics[0]).toMatchObject({ id: row.id, payload: row.payload });
  });

  it('activity round-trips its heart-rate attachment', async () => {
    const client = createSyncClient();
    const act = sampleActivity({ heartRate: [110, 115, 120, 125] });
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { activities: [act] },
    });

    expect(result.stored.activities).toEqual([act.id]);
    expect(srv.store.activities[0]!.attachment).toEqual({ heartRate: [110, 115, 120, 125] });
  });

  it('multi-collection fan-out writes all in parallel', async () => {
    const client = createSyncClient();
    const dm = sampleDailyMetric();
    const ss = sampleSleepSession();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { daily_metrics: [dm], sleep_sessions: [ss] },
    });

    expect(result.stored.daily_metrics).toEqual([dm.id]);
    expect(result.stored.sleep_sessions).toEqual([ss.id]);
    // collections that were not pushed are absent from the map
    expect(result.stored.weekly_metrics).toBeUndefined();
  });

  it('short-circuits setup/auth on repeat call with same url+secret', async () => {
    const client = createSyncClient();
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: {} });

    const events2: SyncProgressEvent[] = [];
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { daily_metrics: [sampleDailyMetric()] },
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
        data: { daily_metrics: [sampleDailyMetric({ isoDate: '2026-05-15' })] },
      });
      const b = client.sync({
        url: slow.url,
        secret: slow.writeSecret,
        data: { daily_metrics: [sampleDailyMetric({ isoDate: '2026-05-16' })] },
      });

      await Promise.all([a, b]);

      // 1 auth probe (warmup) + 2 data pushes
      const batchReqs = slow.requests.filter((r) => r.path.endsWith('/daily_metrics/batch'));
      expect(batchReqs).toHaveLength(3);
      expect(slow.store.daily_metrics).toHaveLength(2);
    } finally {
      await slow.close();
    }
  });

  it('LWW: older updatedAt does not overwrite newer row', async () => {
    const client = createSyncClient();
    const newer = sampleSleepSession({ id: 9001, updatedAt: 2000 });
    const older = sampleSleepSession({ id: 9001, updatedAt: 1000 });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleep_sessions: [newer] } });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleep_sessions: [older] } });
    expect(srv.store.sleep_sessions).toHaveLength(1);
    expect(srv.store.sleep_sessions[0]!.updatedAt).toBe(2000);
  });

  it('weekly metric round-trips with stored ids', async () => {
    const client = createSyncClient();
    const row = sampleWeeklyMetric();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { weekly_metrics: [row] },
    });
    expect(result.stored.weekly_metrics).toEqual([row.id]);
    expect(srv.store.weekly_metrics).toHaveLength(1);
  });

  it('deletions run before upserts and echo ids', async () => {
    const client = createSyncClient();
    // seed
    const seedA = sampleDailyMetric({ id: 100, isoDate: '2026-05-10', metricKey: 'a' });
    const seedB = sampleDailyMetric({ id: 101, isoDate: '2026-05-10', metricKey: 'b' });
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { daily_metrics: [seedA, seedB] },
    });

    // delete seedA, push new row in same call
    const newRow = sampleDailyMetric({ id: 102, isoDate: '2026-05-11', metricKey: 'c' });
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { daily_metrics: [newRow] },
      deletions: { daily_metrics: [100] },
    });

    expect(result.deleted.daily_metrics).toEqual([100]);
    expect(result.stored.daily_metrics).toEqual([102]);
    expect(srv.store.daily_metrics.map((r) => r.id).sort()).toEqual([101, 102]);

    // verify delete request preceded batch request in the recorded log
    const ops = srv.requests
      .filter((r) => r.method === 'POST' && r.path.startsWith('/v1/sync/daily_metrics'))
      .map((r) => r.path);
    const lastDelete = ops.lastIndexOf('/v1/sync/daily_metrics/delete');
    const lastBatch = ops.lastIndexOf('/v1/sync/daily_metrics/batch');
    expect(lastDelete).toBeGreaterThanOrEqual(0);
    expect(lastBatch).toBeGreaterThan(lastDelete);
  });

  it('string ids push and delete next to integer ids, and 5 and "5" stay distinct', async () => {
    const client = createSyncClient();
    const uuid = '019a5e2c-7c1d-7b3e-9f00-1a2b3c4d5e6f';
    const asInt = sampleActivity({ id: 5 });
    const asText = sampleActivity({ id: '5' });
    const asUuid = sampleActivity({ id: uuid });
    const pushed = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { activities: [asInt, asText, asUuid] },
    });

    expect(pushed.stored.activities).toEqual([5, '5', uuid]);
    expect(srv.store.activities.map((r) => r.id)).toEqual([5, '5', uuid]);

    const removed = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: {},
      deletions: { activities: ['5', uuid] },
    });

    expect(removed.deleted.activities).toEqual(['5', uuid]);
    // Only the string "5" went: the integer 5 is another record.
    expect(srv.store.activities.map((r) => r.id)).toEqual([5]);
  });

  it('setDefaultOptions validates and lets sync/wipe omit url+secret', async () => {
    const client = createSyncClient();
    await client.setDefaultOptions({ url: srv.url, secret: srv.writeSecret });
    expect(client.defaults.url).toBe(srv.url);

    const row = sampleDailyMetric();
    const result = await client.sync({ data: { daily_metrics: [row] } });
    expect(result.stored.daily_metrics).toEqual([row.id]);

    const wipeResult = await client.wipe();
    expect(wipeResult.deleted).toBe(1);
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
      await client.sync({ url: other.url, data: { daily_metrics: [row] } });
      expect(other.store.daily_metrics).toHaveLength(1);
      expect(srv.store.daily_metrics ?? []).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it('wipe deletes every record across all collections', async () => {
    const client = createSyncClient();
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: {
        daily_metrics: [sampleDailyMetric(), sampleDailyMetric()],
        weekly_metrics: [sampleWeeklyMetric()],
        sleep_sessions: [sampleSleepSession(), sampleSleepSession(), sampleSleepSession()],
      },
    });
    expect(srv.store.daily_metrics.length).toBe(2);

    const result = await client.wipe({ url: srv.url, secret: srv.writeSecret });
    expect(result.deleted).toBe(6);
    expect(srv.store.daily_metrics).toHaveLength(0);
    expect(srv.store.weekly_metrics).toHaveLength(0);
    expect(srv.store.sleep_sessions).toHaveLength(0);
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
      deletions: { daily_metrics: [99999], sleep_sessions: [99998] },
    });
    expect(result.deleted.daily_metrics).toEqual([99999]);
    expect(result.deleted.sleep_sessions).toEqual([99998]);
  });
});
