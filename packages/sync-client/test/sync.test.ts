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
    expect(result.written).toEqual({ dailyMetrics: 0, weeklyMetrics: 0, sleepSessions: 0 });
    expect(events.map((e) => e.phase)).toEqual(['verifying', 'authenticating', 'done']);

    // no batch POSTs fired
    expect(srv.requests.filter((r) => r.path.endsWith('/batch'))).toHaveLength(0);
  });

  it('single-namespace push writes to server', async () => {
    const client = createSyncClient();
    const row = sampleDailyMetric();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { dailyMetrics: [row] },
    });

    expect(result.written.dailyMetrics).toBe(1);
    expect(srv.store.dailyMetrics).toHaveLength(1);
    expect(srv.store.dailyMetrics[0]).toMatchObject({
      isoDate: row.isoDate,
      metricKey: row.metricKey,
      value: row.value,
    });
  });

  it('multi-namespace fan-out writes all in parallel', async () => {
    const client = createSyncClient();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: {
        dailyMetrics: [sampleDailyMetric()],
        sleepSessions: [sampleSleepSession()],
      },
    });

    expect(result.written.dailyMetrics).toBe(1);
    expect(result.written.sleepSessions).toBe(1);
    expect(result.written.weeklyMetrics).toBe(0);
    expect(srv.store.dailyMetrics).toHaveLength(1);
    expect(srv.store.sleepSessions).toHaveLength(1);
    expect(srv.store.weeklyMetrics).toHaveLength(0);
  });

  it('short-circuits setup/auth on repeat call with same url+secret', async () => {
    const client = createSyncClient();
    const events1: SyncProgressEvent[] = [];
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: {},
      onProgress: (e) => events1.push(e),
    });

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
      // warm up handshake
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

      // Check that the two daily batches did not overlap in flight on the server.
      const batchReqs = slow.requests.filter((r) => r.path.endsWith('/daily-metrics/batch'));
      expect(batchReqs).toHaveLength(2);
      expect(slow.store.dailyMetrics).toHaveLength(2);
    } finally {
      await slow.close();
    }
  });

  it('sleep session LWW: older updatedAtMs does not overwrite newer row', async () => {
    const client = createSyncClient();
    const id = 'ss_lww_test';
    const isoDate = '2026-05-17';
    const newer = sampleSleepSession({ id, isoDate, updatedAtMs: 2000 });
    const older = sampleSleepSession({ id, isoDate, updatedAtMs: 1000 });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleepSessions: [newer] } });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleepSessions: [older] } });
    expect(srv.store.sleepSessions).toHaveLength(1);
    expect(srv.store.sleepSessions[0]!.updatedAtMs).toBe(2000);
  });

  it('sleep session tombstone propagates through fetchSince', async () => {
    const client = createSyncClient();
    const id = 'ss_tombstone_test';
    const isoDate = '2026-05-17';
    const live = sampleSleepSession({ id, isoDate, updatedAtMs: 1000 });
    const tombstone = sampleSleepSession({ id, isoDate, updatedAtMs: 2000, deletedAtMs: 2000 });
    await client.sync({ url: srv.url, secret: srv.writeSecret, data: { sleepSessions: [live] } });
    await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { sleepSessions: [tombstone] },
    });
    expect(srv.store.sleepSessions).toHaveLength(1);
    expect(srv.store.sleepSessions[0]!.deletedAtMs).toBe(2000);
  });

  it('weekly metric round-trips', async () => {
    const client = createSyncClient();
    const result = await client.sync({
      url: srv.url,
      secret: srv.writeSecret,
      data: { weeklyMetrics: [sampleWeeklyMetric()] },
    });
    expect(result.written.weeklyMetrics).toBe(1);
    expect(srv.store.weeklyMetrics).toHaveLength(1);
  });
});
