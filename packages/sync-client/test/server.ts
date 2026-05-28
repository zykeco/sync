import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import type { DailyMetricWrite, SleepSessionWrite, WeeklyMetricWrite } from '@zykeco/sync-protocol';

export interface TestServer {
  url: string;
  writeSecret: string;
  readSecret: string;
  close: () => Promise<void>;
  /** Recorded request log: one entry per inbound HTTP call. */
  requests: { method: string; path: string; auth: string | null }[];
  store: {
    dailyMetrics: DailyMetricWrite[];
    weeklyMetrics: WeeklyMetricWrite[];
    sleepSessions: SleepSessionWrite[];
  };
}

export async function startTestServer(
  opts: {
    writeSecret?: string;
    readSecret?: string;
    /** Inject artificial delay into batch endpoints (ms). */
    batchDelayMs?: number;
  } = {},
): Promise<TestServer> {
  const writeSecret = opts.writeSecret ?? 'write-test';
  const readSecret = opts.readSecret ?? 'read-test';
  const requests: TestServer['requests'] = [];
  const store: TestServer['store'] = {
    dailyMetrics: [],
    weeklyMetrics: [],
    sleepSessions: [],
  };

  const app = new Hono();

  app.use('*', async (c, next) => {
    requests.push({
      method: c.req.method,
      path: new URL(c.req.url).pathname + new URL(c.req.url).search,
      auth: c.req.header('authorization') ?? null,
    });
    await next();
  });

  function checkAuth(auth: string | undefined, level: 'read' | 'write'): boolean {
    if (!auth?.startsWith('Bearer ')) return false;
    const token = auth.slice(7);
    if (level === 'write') return token === writeSecret;
    return token === writeSecret || token === readSecret;
  }

  app.get('/v1/health', (c) => c.json({ ok: true }));

  // Daily metrics
  app.post('/v1/sync/daily-metrics/batch', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    if (opts.batchDelayMs) await new Promise((r) => setTimeout(r, opts.batchDelayMs));
    const body = (await c.req.json()) as { rows: DailyMetricWrite[] };
    const now = Date.now();
    const stored: number[] = [];
    for (const w of body.rows) {
      const idx = store.dailyMetrics.findIndex((r) => r.id === w.id);
      if (idx >= 0) store.dailyMetrics[idx] = { ...w };
      else store.dailyMetrics.push({ ...w });
      stored.push(w.id);
    }
    return c.json({ stored, serverNowMs: now });
  });
  app.post('/v1/sync/daily-metrics/delete', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json()) as { ids: number[] };
    for (const id of body.ids) {
      const idx = store.dailyMetrics.findIndex((r) => r.id === id);
      if (idx >= 0) store.dailyMetrics.splice(idx, 1);
    }
    return c.json({ deleted: body.ids, serverNowMs: Date.now() });
  });

  // Weekly metrics
  app.post('/v1/sync/weekly-metrics/batch', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    if (opts.batchDelayMs) await new Promise((r) => setTimeout(r, opts.batchDelayMs));
    const body = (await c.req.json()) as { rows: WeeklyMetricWrite[] };
    const now = Date.now();
    const stored: number[] = [];
    for (const w of body.rows) {
      const idx = store.weeklyMetrics.findIndex((r) => r.id === w.id);
      if (idx >= 0) store.weeklyMetrics[idx] = { ...w };
      else store.weeklyMetrics.push({ ...w });
      stored.push(w.id);
    }
    return c.json({ stored, serverNowMs: now });
  });
  app.post('/v1/sync/weekly-metrics/delete', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json()) as { ids: number[] };
    for (const id of body.ids) {
      const idx = store.weeklyMetrics.findIndex((r) => r.id === id);
      if (idx >= 0) store.weeklyMetrics.splice(idx, 1);
    }
    return c.json({ deleted: body.ids, serverNowMs: Date.now() });
  });

  // Sleep sessions
  app.post('/v1/sync/sleep-sessions/batch', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    if (opts.batchDelayMs) await new Promise((r) => setTimeout(r, opts.batchDelayMs));
    const body = (await c.req.json()) as { rows: SleepSessionWrite[] };
    const now = Date.now();
    const stored: number[] = [];
    for (const w of body.rows) {
      const idx = store.sleepSessions.findIndex((r) => r.id === w.id);
      if (idx >= 0) {
        // LWW guard
        if (w.updatedAt <= store.sleepSessions[idx]!.updatedAt) continue;
        store.sleepSessions[idx] = { ...w };
      } else {
        store.sleepSessions.push({ ...w });
      }
      stored.push(w.id);
    }
    return c.json({ stored, serverNowMs: now });
  });
  app.post('/v1/sync/sleep-sessions/delete', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json()) as { ids: number[] };
    for (const id of body.ids) {
      const idx = store.sleepSessions.findIndex((r) => r.id === id);
      if (idx >= 0) store.sleepSessions.splice(idx, 1);
    }
    return c.json({ deleted: body.ids, serverNowMs: Date.now() });
  });

  // Stub routes for remaining namespaces (auth-only, no in-memory store)
  for (const ns of [
    'user-timezones',
    'user-profile',
    'daily-stress-burden',
    'heart-rate-minute',
    'hr-zone-history',
    'activities',
    'activity-heart-rate',
  ]) {
    app.post(`/v1/sync/${ns}/batch`, async (c) => {
      if (!checkAuth(c.req.header('authorization'), 'write'))
        return c.json({ error: 'unauthorized' }, 401);
      const body = (await c.req.json()) as { rows: { id: number }[] };
      return c.json({ stored: body.rows.map((r) => r.id), serverNowMs: Date.now() });
    });
    app.post(`/v1/sync/${ns}/delete`, async (c) => {
      if (!checkAuth(c.req.header('authorization'), 'write'))
        return c.json({ error: 'unauthorized' }, 401);
      const body = (await c.req.json()) as { ids: number[] };
      return c.json({ deleted: body.ids, serverNowMs: Date.now() });
    });
  }

  // Wipe
  app.post('/v1/sync/wipe', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json()) as { confirm?: string };
    if (body.confirm !== 'wipe-all-data') {
      return c.json({ code: 'bad_request', message: 'invalid confirm token' }, 400);
    }
    const wiped = {
      dailyMetrics: store.dailyMetrics.length,
      weeklyMetrics: store.weeklyMetrics.length,
      sleepSessions: store.sleepSessions.length,
      userTimezones: 0,
      userProfile: 0,
      dailyStressBurden: 0,
      heartRateMinute: 0,
      hrZoneHistory: 0,
      activities: 0,
      activityHeartRate: 0,
    };
    store.dailyMetrics.length = 0;
    store.weeklyMetrics.length = 0;
    store.sleepSessions.length = 0;
    return c.json({ wiped, serverNowMs: Date.now() });
  });

  return new Promise<TestServer>((resolve) => {
    const server: ServerType = serve({ fetch: app.fetch, port: 0 }, (info) => {
      const url = `http://127.0.0.1:${info.port}`;
      resolve({
        url,
        writeSecret,
        readSecret,
        requests,
        store,
        close: () =>
          new Promise<void>((res, rej) => {
            server.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

let nextId = 1;
function newId(): number {
  return nextId++;
}

export function sampleDailyMetric(overrides: Partial<DailyMetricWrite> = {}): DailyMetricWrite {
  const now = Date.now();
  return {
    id: newId(),
    isoDate: '2026-05-17',
    metricKey: 'rhr',
    value: 58,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function sampleWeeklyMetric(overrides: Partial<WeeklyMetricWrite> = {}): WeeklyMetricWrite {
  const now = Date.now();
  return {
    id: newId(),
    weekStartIsoDate: '2026-05-11',
    metricKey: 'rhr',
    value: 59,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function sampleSleepSession(overrides: Partial<SleepSessionWrite> = {}): SleepSessionWrite {
  const now = Date.now();
  return {
    id: newId(),
    isoDate: '2026-05-17',
    updatedAt: now,
    payloadVersion: 1,
    payload: {
      type: 'night',
      sleepOnsetS: Math.floor(now / 1000) - 8 * 3600,
      wakeTimeS: Math.floor(now / 1000),
      totalInBedS: 8 * 3600,
      totalSleepS: 7 * 3600,
      wasoS: 600,
      sleepEfficiency: 0.9,
      restorativeSleepS: 3 * 3600,
      cycles: [],
      isManual: 0,
      createdAt: now,
    },
    ...overrides,
  };
}
