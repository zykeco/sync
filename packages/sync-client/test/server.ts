import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import type { RecordId, RecordWrite } from '@zykeco/sync-protocol';

export interface TestServer {
  url: string;
  writeSecret: string;
  readSecret: string;
  close: () => Promise<void>;
  /** Recorded request log: one entry per inbound HTTP call. */
  requests: { method: string; path: string; auth: string | null }[];
  /** In-memory records keyed by collection name. */
  store: Record<string, RecordWrite[]>;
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
  const store: TestServer['store'] = {};

  function collection(name: string): RecordWrite[] {
    return (store[name] ??= []);
  }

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

  // Generic wipe — registered before the collection routes (more specific path).
  app.post('/v1/sync/wipe', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json()) as { confirm?: string };
    if (body.confirm !== 'wipe-all-data') {
      return c.json({ code: 'bad_request', message: 'invalid confirm token' }, 400);
    }
    let deleted = 0;
    for (const name of Object.keys(store)) {
      deleted += store[name]!.length;
      store[name]!.length = 0;
    }
    return c.json({ deleted, serverNowMs: Date.now() });
  });

  // Generic collection upsert (LWW on updatedAt, matching the real server).
  app.post('/v1/sync/:collection/batch', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    if (opts.batchDelayMs) await new Promise((r) => setTimeout(r, opts.batchDelayMs));
    const list = collection(c.req.param('collection'));
    const body = (await c.req.json()) as { rows: RecordWrite[] };
    const stored: RecordId[] = [];
    for (const w of body.rows) {
      const idx = list.findIndex((r) => r.id === w.id);
      if (idx >= 0) {
        if (w.updatedAt <= list[idx]!.updatedAt) continue; // LWW guard
        list[idx] = { ...w };
      } else {
        list.push({ ...w });
      }
      stored.push(w.id);
    }
    return c.json({ stored, serverNowMs: Date.now() });
  });

  app.post('/v1/sync/:collection/delete', async (c) => {
    if (!checkAuth(c.req.header('authorization'), 'write'))
      return c.json({ error: 'unauthorized' }, 401);
    const list = collection(c.req.param('collection'));
    const body = (await c.req.json()) as { ids: RecordId[] };
    for (const id of body.ids) {
      const idx = list.findIndex((r) => r.id === id);
      if (idx >= 0) list.splice(idx, 1);
    }
    return c.json({ deleted: body.ids, serverNowMs: Date.now() });
  });

  return new Promise<TestServer>((resolve) => {
    // Bound to the loopback address the client calls: on any-interface, another process holding
    // 127.0.0.1:<port> would answer instead (a 404 from someone else's server).
    const server: ServerType = serve(
      { fetch: app.fetch, port: 0, hostname: '127.0.0.1' },
      (info) => {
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
      },
    );
  });
}

let nextId = 1;
function newId(): number {
  return nextId++;
}

export function sampleDailyMetric(
  overrides: {
    id?: RecordId;
    updatedAt?: number;
    isoDate?: string;
    metricKey?: string;
    value?: number;
  } = {},
): RecordWrite {
  const now = overrides.updatedAt ?? Date.now();
  return {
    id: overrides.id ?? newId(),
    updatedAt: now,
    payloadVersion: 1,
    payload: {
      isoDate: overrides.isoDate ?? '2026-05-17',
      metricKey: overrides.metricKey ?? 'rhr',
      value: overrides.value ?? 58,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export function sampleWeeklyMetric(
  overrides: {
    id?: RecordId;
    updatedAt?: number;
    weekStartIsoDate?: string;
    metricKey?: string;
  } = {},
): RecordWrite {
  const now = overrides.updatedAt ?? Date.now();
  return {
    id: overrides.id ?? newId(),
    updatedAt: now,
    payloadVersion: 1,
    payload: {
      weekStartIsoDate: overrides.weekStartIsoDate ?? '2026-05-11',
      metricKey: overrides.metricKey ?? 'rhr',
      value: 59,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export function sampleSleepSession(
  overrides: { id?: RecordId; updatedAt?: number; isoDate?: string } = {},
): RecordWrite {
  const now = overrides.updatedAt ?? Date.now();
  return {
    id: overrides.id ?? newId(),
    updatedAt: now,
    payloadVersion: 1,
    payload: {
      type: 'night',
      isoDate: overrides.isoDate ?? '2026-05-17',
      sleepOnsetS: Math.floor(now / 1000) - 8 * 3600,
      wakeTimeS: Math.floor(now / 1000),
      totalSleepS: 7 * 3600,
      cycles: [],
      createdAt: now,
    },
  };
}

export function sampleActivity(
  overrides: {
    id?: RecordId;
    updatedAt?: number;
    startedAtUtc?: number;
    heartRate?: number[];
  } = {},
): RecordWrite {
  const now = overrides.updatedAt ?? Date.now();
  return {
    id: overrides.id ?? newId(),
    updatedAt: now,
    payloadVersion: 1,
    payload: {
      type: 'run',
      source: 'watch',
      startedAtUtc: overrides.startedAtUtc ?? now - 3_600_000,
      endedAtUtc: now,
      createdAt: now,
      updatedAt: now,
    },
    attachment: { heartRate: overrides.heartRate ?? [120, 130, 140] },
  };
}
