import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  DEFAULT_SHARING_POLICY,
  WIPE_CONFIRM_TOKEN,
  type RecordWrite,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import type { Hono } from 'hono';

import { buildApp } from '../../src/app.js';
import { createDb, type Db } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { Env } from '../../src/env.js';
import { createChangeLimiter, type ChangeLimiter } from '../../src/routes/sharing.js';
import { createWriteGate, type WriteGate } from '../../src/sharing/gate.js';
import { readSharingPolicyOf, STORE_META_SHARING } from '../../src/sharing/policy.js';
import { makeEnv } from '../helpers.js';

const T0 = Date.UTC(2026, 11, 1);

const custom = (...groups: string[]): SharingManifest =>
  ({ v: 1, mode: 'custom', groups }) as SharingManifest;
const ALL: SharingManifest = { v: 1, mode: 'all' };

const rec = (id: string, payload: Record<string, unknown>, attachment?: unknown): RecordWrite =>
  ({
    id,
    updatedAt: T0,
    payloadVersion: 1,
    payload,
    ...(attachment === undefined ? {} : { attachment }),
  }) as RecordWrite;

const metric = (key: string, value: number) =>
  rec(`${key}:2026-12-01`, { metricKey: key, isoDate: '2026-12-01', value });

const NIGHT = rec('n1', {
  startUtc: T0,
  durationMin: 455,
  sleepMeanStress: 37,
  sleepStressBurden: 0.25,
  sleepScore: 83,
});

interface Server {
  app: Hono;
  db: Db;
  env: Env;
  gate: WriteGate;
  send(method: string, path: string, body?: unknown, token?: string): Promise<Response>;
  close(): void;
}

async function startServer(limiter?: ChangeLimiter): Promise<Server> {
  const env = makeEnv({ mcpEnabled: false });
  const db = createDb(env.databaseUrl);
  await runMigrations(db);
  const gate = createWriteGate();
  const app = buildApp(db, env, {
    gate,
    sharingLimiter: limiter ?? createChangeLimiter(Infinity),
  });
  return {
    app,
    db,
    env,
    gate,
    send: async (method, path, body, token = env.writeSecret) =>
      app.request(path, {
        method,
        headers: [
          ['authorization', `Bearer ${token}`],
          ['content-type', 'application/json'],
        ],
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    close() {
      db.$client.close();
      rmSync(dirname(env.databaseUrl.slice('file:'.length)), { recursive: true, force: true });
    },
  };
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

async function push(s: Server, collection: string, rows: RecordWrite[]) {
  const res = await s.send('POST', `/v1/sync/${collection}/batch`, { rows });
  assert.equal(res.status, 200);
  return json(res);
}

async function put(s: Server, manifest: SharingManifest, baseRevision: number) {
  return s.send('PUT', '/v1/sync/sharing', { manifest, baseRevision });
}

async function stored(s: Server): Promise<string[]> {
  const rs = await s.db.$client.execute(
    'SELECT collection, id FROM records ORDER BY collection, id',
  );
  return rs.rows.map((r) => `${String(r.collection)}/${String(r.id)}`);
}

async function payloadOf(s: Server, collection: string, id: string) {
  const rs = await s.db.$client.execute({
    sql: 'SELECT payload, attachment FROM records WHERE collection = ? AND id = ?',
    args: [collection, id],
  });
  const row = rs.rows[0];
  if (!row) return null;
  return {
    payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
    attachment: row.attachment === null ? null : (JSON.parse(String(row.attachment)) as unknown),
  };
}

async function seed(s: Server) {
  await push(s, 'sleep_sessions', [NIGHT]);
  await push(s, 'daily_stress_burden', [rec('d1', { isoDate: '2026-12-01', burden: 0.3 })]);
  await push(s, 'daily_metrics', [metric('stress_level', 40), metric('sleep_optimum_s', 27000)]);
  await push(s, 'activities', [rec('a1', { startUtc: T0, loadScore: 5 }, { hr: [120, 130] })]);
}

describe('sharing policy routes', () => {
  let s: Server;
  beforeEach(async () => {
    s = await startServer();
  });
  afterEach(() => s.close());

  it('answers everything shared at revision 0 without a stored policy, to the write secret only', async () => {
    const res = await s.send('GET', '/v1/sync/sharing');
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), DEFAULT_SHARING_POLICY);
    assert.equal(
      (await s.send('GET', '/v1/sync/sharing', undefined, s.env.readSecret)).status,
      401,
    );
    const read = await s.send(
      'PUT',
      '/v1/sync/sharing',
      { manifest: ALL, baseRevision: 1 },
      s.env.readSecret,
    );
    assert.equal(read.status, 401);
  });

  it('stores a change and enforces the whole policy on data that arrived before it', async () => {
    await seed(s);
    const res = await put(s, custom('sleep'), 0);
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { manifest: custom('sleep'), revision: 1 });
    assert.deepEqual(await readSharingPolicyOf(s.db), { manifest: custom('sleep'), revision: 1 });

    // Records of withheld groups are deleted, with tombstones for the change feed.
    assert.deepEqual(await stored(s), [
      'daily_metrics/sleep_optimum_s:2026-12-01',
      'sleep_sessions/n1',
    ]);
    const tombstones = await s.db.$client.execute(
      'SELECT collection, id FROM record_tombstones ORDER BY collection, id',
    );
    assert.deepEqual(
      tombstones.rows.map((r) => `${String(r.collection)}/${String(r.id)}`),
      ['activities/a1', 'daily_metrics/stress_level:2026-12-01', 'daily_stress_burden/d1'],
    );
    // Withheld embedded fields are removed in place.
    const night = await payloadOf(s, 'sleep_sessions', 'n1');
    assert.equal(night?.payload.sleepMeanStress, null);
    assert.equal(night?.payload.sleepStressBurden, null);
    assert.equal(night?.payload.sleepScore, null);
    assert.equal(night?.payload.durationMin, 455);
  });

  it('strips an attachment of a withheld group and keeps the record', async () => {
    await seed(s);
    assert.equal((await put(s, custom('activity'), 0)).status, 200);
    const activity = await payloadOf(s, 'activities', 'a1');
    assert.equal(activity?.attachment, null);
    assert.equal(activity?.payload.loadScore, null);
  });

  it('answers 409 sharing_conflict with the stored policy for a stale baseRevision, changing nothing', async () => {
    await seed(s);
    assert.equal((await put(s, custom('sleep', 'stress'), 0)).status, 200);
    const res = await put(s, custom('sleep'), 0);
    assert.equal(res.status, 409);
    const body = await json(res);
    assert.equal(body.code, 'sharing_conflict');
    assert.equal(typeof body.message, 'string');
    assert.deepEqual(body.policy, { manifest: custom('sleep', 'stress'), revision: 1 });
    assert.ok((await stored(s)).includes('daily_stress_burden/d1'));
  });

  it('answers the stored policy for the same manifest, whatever baseRevision says', async () => {
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);
    for (const base of [0, 1, 7]) {
      const res = await put(s, custom('sleep'), base);
      assert.equal(res.status, 200);
      assert.deepEqual(await json(res), { manifest: custom('sleep'), revision: 1 });
    }
    // Everything shared is the same manifest as no stored policy: no bump.
    const fresh = await startServer();
    try {
      const res = await put(fresh, ALL, 5);
      assert.deepEqual(await json(res), DEFAULT_SHARING_POLICY);
    } finally {
      fresh.close();
    }
  });

  it('widens with a new revision and deletes nothing', async () => {
    await seed(s);
    const narrowed = custom('sleep', 'stress', 'scores', 'activity', 'heart_rate_minute');
    assert.equal((await put(s, narrowed, 0)).status, 200);
    const before = await stored(s);
    const res = await put(s, ALL, 1);
    assert.deepEqual(await json(res), { manifest: ALL, revision: 2 });
    assert.deepEqual(await stored(s), before);
  });

  it('drops unknown group names and refuses a body that is not a change', async () => {
    const res = await s.send('PUT', '/v1/sync/sharing', {
      manifest: { v: 1, mode: 'custom', groups: ['sleep', 'telepathy', 'basics'] },
      baseRevision: 0,
    });
    assert.equal(res.status, 200);
    assert.deepEqual((await json(res)).manifest, custom('sleep'));
    for (const body of [
      {},
      { manifest: ALL },
      { manifest: { v: 2, mode: 'all' }, baseRevision: 0 },
      { manifest: ALL, baseRevision: -1 },
    ]) {
      const bad = await s.send('PUT', '/v1/sync/sharing', body);
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.equal((await json(bad)).code, 'bad_request');
    }
  });

  it('keeps the policy through a wipe', async () => {
    await seed(s);
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);
    const wipe = await s.send('POST', '/v1/sync/wipe', { confirm: WIPE_CONFIRM_TOKEN });
    assert.equal(wipe.status, 200);
    assert.deepEqual(await stored(s), []);
    assert.deepEqual(await json(await s.send('GET', '/v1/sync/sharing')), {
      manifest: custom('sleep'),
      revision: 1,
    });
    // And a push after the wipe is still filtered by it.
    const after = await push(s, 'daily_stress_burden', [rec('d2', { isoDate: '2026-12-02' })]);
    assert.equal(after.filtered, 1);
    assert.deepEqual(await stored(s), []);
  });

  it('keeps the policy when the profile is deleted', async () => {
    await push(s, 'user_profile', [rec('profile', { unitSystem: 'metric' })]);
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);
    const del = await s.send('POST', '/v1/sync/user_profile/delete', { ids: ['profile'] });
    assert.equal(del.status, 200);
    assert.deepEqual((await json(del)).deleted, ['profile']);
    assert.deepEqual(await json(await s.send('GET', '/v1/sync/sharing')), {
      manifest: custom('sleep'),
      revision: 1,
    });
  });

  it('commits the policy and the enforcement together or not at all', async () => {
    await seed(s);
    // Any deletion fails: the enforcement statement of the batch aborts it.
    await s.db.$client.execute(
      "CREATE TRIGGER fail_delete BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    const before = await stored(s);
    const res = await put(s, custom('sleep'), 0);
    assert.equal(res.status, 500);
    assert.deepEqual(await readSharingPolicyOf(s.db), DEFAULT_SHARING_POLICY);
    assert.deepEqual(await stored(s), before);
    assert.equal((await payloadOf(s, 'sleep_sessions', 'n1'))?.payload.sleepMeanStress, 37);

    // Once the store works again, the retry applies everything.
    await s.db.$client.execute('DROP TRIGGER fail_delete');
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);
    assert.deepEqual(await stored(s), [
      'daily_metrics/sleep_optimum_s:2026-12-01',
      'sleep_sessions/n1',
    ]);
  });

  it('refuses a stored value that is not a policy rather than sharing everything', async () => {
    await s.db.$client.execute({
      sql: 'INSERT INTO store_meta (key, value) VALUES (?, ?)',
      args: [STORE_META_SHARING, '{"manifest":"nope"}'],
    });
    await assert.rejects(readSharingPolicyOf(s.db), /does not hold a sharing policy/);
  });
});

describe('sharing: write-time enforcement', () => {
  let s: Server;
  beforeEach(async () => {
    s = await startServer();
  });
  afterEach(() => s.close());

  it('stores everything and reports nothing filtered while everything is shared', async () => {
    const body = await push(s, 'daily_stress_burden', [rec('d1', { isoDate: '2026-12-01' })]);
    assert.deepEqual(body.stored, ['d1']);
    assert.equal(body.filtered, 0);
  });

  it('drops withheld rows and strips withheld fields, acknowledging both', async () => {
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);

    const stress = await push(s, 'daily_stress_burden', [rec('d1', { isoDate: '2026-12-01' })]);
    assert.deepEqual(stress.stored, ['d1']);
    assert.equal(stress.filtered, 1);

    const metrics = await push(s, 'daily_metrics', [
      metric('stress_level', 40),
      metric('sleep_optimum_s', 27000),
    ]);
    assert.deepEqual(
      new Set(metrics.stored as string[]),
      new Set(['stress_level:2026-12-01', 'sleep_optimum_s:2026-12-01']),
    );
    assert.equal(metrics.filtered, 1);

    const night = await push(s, 'sleep_sessions', [NIGHT]);
    assert.deepEqual(night.stored, ['n1']);
    assert.equal(night.filtered, 1);

    assert.deepEqual(await stored(s), [
      'daily_metrics/sleep_optimum_s:2026-12-01',
      'sleep_sessions/n1',
    ]);
    const kept = await payloadOf(s, 'sleep_sessions', 'n1');
    assert.equal(kept?.payload.sleepMeanStress, null);
    assert.equal(kept?.payload.durationMin, 455);
  });

  it('does not report a stale write as stored, nor count it as filtered when nothing was withheld', async () => {
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);
    await push(s, 'sleep_sessions', [rec('n2', { durationMin: 400 })]);
    const stale = await push(s, 'sleep_sessions', [
      { ...rec('n2', { durationMin: 300 }), updatedAt: T0 - 1 } as RecordWrite,
    ]);
    assert.deepEqual(stale.stored, []);
    assert.equal(stale.filtered, 0);
  });
});

describe('sharing: the write gate', () => {
  let s: Server;
  beforeEach(async () => {
    s = await startServer();
  });
  afterEach(() => s.close());

  it('lets admitted writes finish first and answers 423 to writes, wipes and changes meanwhile', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // A sync write already admitted, still running.
    const inFlight = s.gate.shared(() => held);

    let changed = false;
    const change = put(s, custom('sleep'), 0).then((res) => {
      changed = true;
      return res;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(changed, false, 'the change waits for the admitted write');

    const batch = await s.send('POST', '/v1/sync/daily_stress_burden/batch', {
      rows: [rec('d1', { isoDate: '2026-12-01' })],
    });
    assert.equal(batch.status, 423);
    assert.deepEqual(await json(batch), {
      code: 'data_deleting',
      message: 'data on this server is being changed or deleted, retry later',
    });
    const del = await s.send('POST', '/v1/sync/daily_stress_burden/delete', { ids: ['d1'] });
    assert.equal(del.status, 423);
    const wipe = await s.send('POST', '/v1/sync/wipe', { confirm: WIPE_CONFIRM_TOKEN });
    assert.equal(wipe.status, 423);
    const second = await put(s, custom('stress'), 0);
    assert.equal(second.status, 423);

    release();
    await inFlight;
    const res = await change;
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { manifest: custom('sleep'), revision: 1 });

    // Open again once the change is done.
    const after = await s.send('POST', '/v1/sync/daily_stress_burden/batch', {
      rows: [rec('d1', { isoDate: '2026-12-01' })],
    });
    assert.equal(after.status, 200);
    assert.equal((await json(after)).filtered, 1);
  });

  it('answers 423 to a change while a wipe runs', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wiping = s.gate.exclusive(() => held);
    assert.equal((await put(s, custom('sleep'), 0)).status, 423);
    release();
    await wiping;
    assert.equal((await put(s, custom('sleep'), 0)).status, 200);
  });
});

describe('sharing: rate limit', () => {
  it('answers 429 with Retry-After past the budget; the same manifest never counts', async () => {
    const s = await startServer(createChangeLimiter(2));
    try {
      assert.equal((await put(s, custom('sleep'), 0)).status, 200);
      assert.equal((await put(s, custom('sleep'), 1)).status, 200);
      assert.equal((await put(s, ALL, 1)).status, 200);
      const limited = await put(s, custom('stress'), 2);
      assert.equal(limited.status, 429);
      assert.equal((await json(limited)).code, 'rate_limited');
      const retryAfter = Number(limited.headers.get('retry-after'));
      assert.ok(retryAfter > 0 && retryAfter <= 3600, String(retryAfter));
      // The stored manifest still answers 200.
      assert.equal((await put(s, ALL, 0)).status, 200);
    } finally {
      s.close();
    }
  });

  it('frees the budget as the window moves', () => {
    const limiter = createChangeLimiter(1, 1000);
    assert.equal(limiter.hit(0).ok, true);
    assert.deepEqual(limiter.hit(500), { ok: false, retryAfterSeconds: 1 });
    assert.equal(limiter.hit(1000).ok, true);
  });
});

describe('health', () => {
  it('names the features of this server', async () => {
    const s = await startServer();
    try {
      const res = await s.send('GET', '/v1/health');
      assert.equal(res.status, 200);
      assert.deepEqual(await json(res), { ok: true, features: ['sharing', 'scoped_keys'] });
    } finally {
      s.close();
    }
  });
});
