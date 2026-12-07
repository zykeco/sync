import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { TOMBSTONE_RETENTION_MS } from '@zykeco/server-core';

import { pruneTombstones } from '../src/stores/change-feed.js';
import { startTestApp, type TestContext } from './helpers.js';

/**
 * The sync write path (`/v1/sync/:collection/batch|delete`), its bearer
 * middleware and the wipe, driven over HTTP against a migrated store, with the
 * change feed effects each write must have: the REST change feed and its
 * cursors depend on them.
 */

const BATCH = '/v1/sync/daily_metrics/batch';
const DELETE = '/v1/sync/daily_metrics/delete';

function post(ctx: TestContext, path: string, body: unknown, authorization?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorization !== undefined) headers.authorization = authorization;
  return fetch(`${ctx.url}${path}`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const write = (ctx: TestContext) => `Bearer ${ctx.env.writeSecret}`;

const row = (id: number | string, updatedAt: number, value: number) => ({
  id,
  updatedAt,
  payloadVersion: 1,
  payload: { isoDate: '2026-01-05', metricKey: 'hrv_rmssd', value, createdAt: 1000, updatedAt },
});

async function one(ctx: TestContext, sql: string, args: (string | number)[] = []) {
  const result = await ctx.db.$client.execute({ sql, args });
  return result.rows[0];
}

const count = async (ctx: TestContext, table: string) =>
  Number((await one(ctx, `SELECT count(*) AS n FROM ${table}`))!.n);

const meta = async (ctx: TestContext, key: string) =>
  Number((await one(ctx, 'SELECT value FROM store_meta WHERE key = ?', [key]))!.value);

async function stored(ctx: TestContext, id: string) {
  const r = await one(
    ctx,
    'SELECT payload, change_seq FROM records WHERE collection = ? AND id = ?',
    ['daily_metrics', id],
  );
  if (!r) return null;
  return { payload: JSON.parse(String(r.payload)) as { value: number }, seq: Number(r.change_seq) };
}

async function reset(ctx: TestContext) {
  await ctx.db.$client.batch(
    [
      'DELETE FROM records',
      'DELETE FROM record_tombstones',
      "DELETE FROM store_meta WHERE key = 'wiping'",
    ],
    'write',
  );
}

describe('sync routes: bearer auth', () => {
  let ctx: TestContext;
  before(async () => {
    ctx = await startTestApp();
  });
  after(async () => {
    await ctx.close();
  });

  const body = { rows: [row('a', 1000, 1)] };

  it('answers 401 without an Authorization header', async () => {
    const res = await post(ctx, BATCH, body);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), {
      code: 'unauthorized',
      message: 'invalid or missing bearer token',
    });
  });

  it('refuses the read secret on a write route', async () => {
    const res = await post(ctx, BATCH, body, `Bearer ${ctx.env.readSecret}`);
    assert.equal(res.status, 401);
  });

  it('refuses another scheme', async () => {
    const res = await post(ctx, BATCH, body, `Basic ${ctx.env.writeSecret}`);
    assert.equal(res.status, 401);
  });

  it('refuses a header with more than one token after Bearer', async () => {
    for (const header of [
      `Bearer ${ctx.env.writeSecret} extra`,
      `Bearer extra ${ctx.env.writeSecret}`,
      `Bearer ${ctx.env.writeSecret} ${ctx.env.writeSecret}`,
      `Bearer${ctx.env.writeSecret}`,
    ]) {
      const res = await post(ctx, BATCH, body, header);
      assert.equal(res.status, 401, header);
    }
  });

  it('accepts the write secret', async () => {
    const res = await post(ctx, BATCH, body, write(ctx));
    assert.equal(res.status, 200);
  });

  it('answers 404 for an unknown collection, after auth', async () => {
    const path = '/v1/sync/not_a_collection/batch';
    assert.equal((await post(ctx, path, body)).status, 401);
    const res = await post(ctx, path, body, write(ctx));
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'not_found');
  });
});

describe('sync routes: batch and delete', () => {
  let ctx: TestContext;
  before(async () => {
    ctx = await startTestApp();
  });
  after(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await reset(ctx);
  });

  it('stores a valid batch and stamps it in the change feed', async () => {
    const headBefore = await meta(ctx, 'change_seq');
    const res = await post(ctx, BATCH, { rows: [row('m1', 1000, 42.5)] }, write(ctx));
    assert.equal(res.status, 200);
    const ack = (await res.json()) as { stored: unknown[]; serverNowMs: number };
    assert.deepEqual(ack.stored, ['m1']);
    assert.equal(typeof ack.serverNowMs, 'number');
    const r = await stored(ctx, 'm1');
    assert.equal(r?.payload.value, 42.5);
    assert.equal(r?.seq, headBefore + 1);
    assert.equal(await meta(ctx, 'change_seq'), headBefore + 1);
  });

  it('keeps integer and string ids apart', async () => {
    const res = await post(ctx, BATCH, { rows: [row(5, 1000, 1), row('5', 1000, 2)] }, write(ctx));
    assert.deepEqual(((await res.json()) as { stored: unknown[] }).stored, [5, '5']);
    assert.equal(await count(ctx, 'records'), 2);
  });

  it('answers 400 for an invalid row', async () => {
    const res = await post(
      ctx,
      BATCH,
      { rows: [{ id: 'm1', updatedAt: 1000, payloadVersion: 1 }] },
      write(ctx),
    );
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { code: string }).code, 'bad_request');
    assert.equal(await count(ctx, 'records'), 0);
  });

  it('answers 400 for a malformed JSON body', async () => {
    const res = await post(ctx, BATCH, '{"rows": [', write(ctx));
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { code: 'bad_request', message: 'invalid JSON body' });
  });

  it('answers 400 for more than 500 rows', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => row(`m${i}`, 1000, i));
    const res = await post(ctx, BATCH, { rows }, write(ctx));
    assert.equal(res.status, 400);
  });

  it('ignores an older or equal updatedAt (last write wins) without advancing the feed', async () => {
    await post(ctx, BATCH, { rows: [row('m1', 1000, 42.5)] }, write(ctx));
    const first = await stored(ctx, 'm1');
    const head = await meta(ctx, 'change_seq');

    for (const updatedAt of [500, 1000]) {
      const res = await post(ctx, BATCH, { rows: [row('m1', updatedAt, 99)] }, write(ctx));
      assert.equal(res.status, 200);
      assert.deepEqual(((await res.json()) as { stored: unknown[] }).stored, []);
      assert.deepEqual(await stored(ctx, 'm1'), first);
      assert.equal(await meta(ctx, 'change_seq'), head);
    }

    const res = await post(ctx, BATCH, { rows: [row('m1', 2000, 77)] }, write(ctx));
    assert.deepEqual(((await res.json()) as { stored: unknown[] }).stored, ['m1']);
    const newer = await stored(ctx, 'm1');
    assert.equal(newer?.payload.value, 77);
    assert.equal(newer?.seq, head + 1);
  });

  it('deletes by id, leaves a tombstone, and reports only ids that existed', async () => {
    await post(ctx, BATCH, { rows: [row('m1', 1000, 1)] }, write(ctx));
    const head = await meta(ctx, 'change_seq');

    const res = await post(ctx, DELETE, { ids: ['m1', 'never-existed'] }, write(ctx));
    assert.equal(res.status, 200);
    const ack = (await res.json()) as { deleted: unknown[]; serverNowMs: number };
    assert.deepEqual(ack.deleted, ['m1']);
    assert.equal(typeof ack.serverNowMs, 'number');
    assert.equal(await stored(ctx, 'm1'), null);

    const tombstones = await ctx.db.$client.execute(
      'SELECT collection, id, change_seq FROM record_tombstones',
    );
    assert.deepEqual(
      tombstones.rows.map((t) => [t.collection, t.id, Number(t.change_seq)]),
      [['daily_metrics', 'm1', head + 1]],
    );
  });

  it('clears the tombstone when the id is written again', async () => {
    await post(ctx, BATCH, { rows: [row('m1', 1000, 1)] }, write(ctx));
    await post(ctx, DELETE, { ids: ['m1'] }, write(ctx));
    await post(ctx, BATCH, { rows: [row('m1', 2000, 2)] }, write(ctx));
    assert.equal(await count(ctx, 'record_tombstones'), 0);
    assert.equal((await stored(ctx, 'm1'))?.payload.value, 2);
  });

  it('answers 400 for a delete without ids', async () => {
    const res = await post(ctx, DELETE, {}, write(ctx));
    assert.equal(res.status, 400);
  });
});

describe('sync routes: wipe', () => {
  let ctx: TestContext;
  before(async () => {
    ctx = await startTestApp();
  });
  after(async () => {
    await ctx.close();
  });

  it('needs the write secret', async () => {
    const res = await post(
      ctx,
      '/v1/sync/wipe',
      { confirm: 'wipe-all-data' },
      `Bearer ${ctx.env.readSecret}`,
    );
    assert.equal(res.status, 401);
  });

  it('needs the confirmation token', async () => {
    for (const body of [{}, { confirm: 'yes' }, { confirm: 'wipe-all-data', extra: 1 }]) {
      const res = await post(ctx, '/v1/sync/wipe', body, write(ctx));
      assert.equal(res.status, 400, JSON.stringify(body));
    }
  });

  it('deletes every record, clears tombstones without writing new ones, and draws a new epoch', async () => {
    await post(ctx, BATCH, { rows: [row('m1', 1000, 1), row('m2', 1000, 2)] }, write(ctx));
    await post(
      ctx,
      '/v1/sync/user_timezones/batch',
      {
        rows: [{ id: 1, updatedAt: 1000, payloadVersion: 1, payload: { tz: 'Europe/Berlin' } }],
      },
      write(ctx),
    );
    await post(ctx, DELETE, { ids: ['m2'] }, write(ctx));
    assert.equal(await count(ctx, 'record_tombstones'), 1);
    const epoch = await meta(ctx, 'epoch');
    const head = await meta(ctx, 'change_seq');

    const res = await post(ctx, '/v1/sync/wipe', { confirm: 'wipe-all-data' }, write(ctx));
    assert.equal(res.status, 200);
    const ack = (await res.json()) as { deleted: number; serverNowMs: number };
    assert.equal(ack.deleted, 2);
    assert.equal(typeof ack.serverNowMs, 'number');

    assert.equal(await count(ctx, 'records'), 0);
    assert.equal(await count(ctx, 'record_tombstones'), 0);
    assert.notEqual(await meta(ctx, 'epoch'), epoch);
    assert.equal(await meta(ctx, 'change_seq'), head);
    assert.equal(await meta(ctx, 'pruned_through'), 0);
    assert.equal(await one(ctx, "SELECT 1 FROM store_meta WHERE key = 'wiping'"), undefined);

    // Deletes after the wipe write tombstones again.
    await post(ctx, BATCH, { rows: [row('m3', 1000, 3)] }, write(ctx));
    await post(ctx, DELETE, { ids: ['m3'] }, write(ctx));
    assert.equal(await count(ctx, 'record_tombstones'), 1);
  });
});

describe('change feed tombstone pruning', () => {
  let ctx: TestContext;
  before(async () => {
    ctx = await startTestApp();
  });
  after(async () => {
    await ctx.close();
  });

  it('drops tombstones past the retention and records the pruned sequence', async () => {
    await post(ctx, BATCH, { rows: [row('old', 1000, 1), row('new', 1000, 2)] }, write(ctx));
    await post(ctx, DELETE, { ids: ['old', 'new'] }, write(ctx));
    const oldSeq = Number(
      (await one(ctx, "SELECT change_seq FROM record_tombstones WHERE id = 'old'"))!.change_seq,
    );
    const longAgo = Date.now() - TOMBSTONE_RETENTION_MS - 60_000;
    await ctx.db.$client.execute({
      sql: "UPDATE record_tombstones SET deleted_at = ? WHERE id = 'old'",
      args: [longAgo],
    });

    await pruneTombstones(ctx.db);

    const left = await ctx.db.$client.execute('SELECT id FROM record_tombstones');
    assert.deepEqual(
      left.rows.map((r) => r.id),
      ['new'],
    );
    assert.equal(await meta(ctx, 'pruned_through'), oldSeq);
  });
});
