import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CHANGE_FEED_PRUNE_TOMBSTONES,
  CHANGE_FEED_WIPE_BEGIN,
  CHANGE_FEED_WIPE_END,
} from '@zykeco/server-core';
import type { RecordWrite } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import {
  applyEndpointPatch,
  AUTO_DISABLE_AFTER_MS,
  buildDataWipedDelivery,
  buildTestDelivery,
  changeNeedsDataRead,
  createWebhookRoutes,
  createMemoryWebhookStore,
  createWebhookEngine,
  DELIVERY_SCHEDULE_MS,
  generateWebhookSecret,
  initialCursor,
  isValidWebhookSecret,
  readChanges,
  RESPONSE_EXCERPT_BYTES,
  signWebhookPayload,
  verifyWebhook,
  webhookHeaders,
  type Scope,
  type WebhookEndpoint,
  type WebhookEngineDeps,
  type WebhookStore,
} from '../src/index.js';
import { createTestStore, pushRecords, type TestStore } from './harness.js';

const T0 = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;

describe('webhook signing', () => {
  // The example of the Standard Webhooks specification.
  it('matches the Standard Webhooks test vector', () => {
    assert.equal(
      signWebhookPayload(
        'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
        'msg_p5jXN8AQM9LWM0D4loKWxJek',
        1614265330,
        '{"test": 2432232314}',
      ),
      'g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    );
  });

  it('verifies within the tolerance, with any listed signature, and nothing else', () => {
    const current = generateWebhookSecret();
    const previous = generateWebhookSecret();
    const body = '{"type":"webhook.test"}';
    const at = T0;
    const headers = webhookHeaders({
      id: 'msg_1',
      timestampSeconds: at / 1000,
      body,
      secrets: [current, previous],
    });
    assert.equal(headers['webhook-signature']!.split(' ').length, 2);
    for (const secret of [current, previous]) {
      assert.equal(verifyWebhook({ body, headers, secret, now: at + 299_000 }), true);
    }
    assert.equal(verifyWebhook({ body, headers, secret: current, now: at + 301_000 }), false);
    assert.equal(verifyWebhook({ body, headers, secret: current, now: at - 301_000 }), false);
    assert.equal(verifyWebhook({ body: `${body} `, headers, secret: current, now: at }), false);
    assert.equal(verifyWebhook({ body, headers, secret: generateWebhookSecret(), now: at }), false);
    assert.equal(
      verifyWebhook({ body, headers: new Headers(headers), secret: current, now: at }),
      true,
    );
  });

  it('accepts whsec_ secrets and long raw strings, signing raw ones by their UTF-8 bytes', () => {
    assert.ok(isValidWebhookSecret(generateWebhookSecret()));
    assert.ok(isValidWebhookSecret('x'.repeat(32)));
    assert.ok(!isValidWebhookSecret('x'.repeat(31)));
    assert.ok(!isValidWebhookSecret('whsec_short'));
    assert.ok(!isValidWebhookSecret('whsec_not base64!'));
    const raw = 'a-self-hosted-secret-of-32-chars!';
    const headers = webhookHeaders({ id: 'm', timestampSeconds: 1, body: '{}', secrets: [raw] });
    assert.equal(verifyWebhook({ body: '{}', headers, secret: raw, now: 1000 }), true);
  });
});

/** A sent event as the tests read it (fields of every event type, all optional in practice). */
interface SentEvent {
  type: string;
  timestamp: string;
  data: {
    collection?: string;
    upserted: unknown[];
    deleted: unknown[];
    cursor: { from: string; to: string };
    records: Record<string, unknown>[];
    recordsTruncated?: boolean;
    reason?: string;
  };
}

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
  redirect: RequestRedirect | undefined;
}

type Responder = (sent: Sent, signal: AbortSignal) => Response | Promise<Response>;

async function setup(
  options: {
    endpoint?: Partial<WebhookEndpoint>;
    respond?: Responder;
    engine?: Partial<WebhookEngineDeps>;
    cursorAtHead?: boolean;
  } = {},
) {
  const records: TestStore = await createTestStore();
  const memory = createMemoryWebhookStore();
  let clock = T0;
  const sent: Sent[] = [];
  let respond: Responder = options.respond ?? (() => new Response('ok', { status: 200 }));
  const endpoint: WebhookEndpoint = {
    id: 'ep1',
    url: 'https://hooks.example/zyke',
    description: null,
    collections: null,
    events: null,
    includeRecords: false,
    groups: null,
    enabled: true,
    disabledReason: null,
    configRevision: 1,
    secret: generateWebhookSecret(),
    previousSecret: null,
    previousValidUntil: null,
    createdAt: T0,
    updatedAt: T0,
    lastSuccessAt: null,
    lastFailureAt: null,
    failingSince: null,
    ...options.endpoint,
  };
  memory.addEndpoint(
    endpoint,
    options.cursorAtHead === false ? undefined : await initialCursor(records.client),
  );
  const engine = createWebhookEngine({
    store: memory.store,
    openRecords: () => records.client,
    now: () => clock,
    fetch: (async (url: string, init: RequestInit) => {
      const s: Sent = {
        url,
        headers: init.headers as Record<string, string>,
        body: String(init.body),
        redirect: init.redirect,
      };
      sent.push(s);
      return respond(s, init.signal!);
    }) as typeof fetch,
    ...options.engine,
  });
  return {
    records,
    memory,
    engine,
    endpoint,
    sent,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
    setResponder(r: Responder) {
      respond = r;
    },
    push: (collection: string, rows: RecordWrite[]) =>
      pushRecords(records.client, collection, rows),
    async remove(collection: string, ids: (string | number)[]) {
      await records.client.batch(
        ids.map((id) => ({
          sql: 'DELETE FROM records WHERE collection = ? AND id = ?',
          args: [collection, typeof id === 'number' ? BigInt(id) : id],
        })),
        'write',
      );
    },
    async wipeRecords() {
      await records.client.batch(
        [...CHANGE_FEED_WIPE_BEGIN, 'DELETE FROM records', ...CHANGE_FEED_WIPE_END],
        'write',
      );
    },
    bodies: () => sent.map((s) => JSON.parse(s.body) as SentEvent),
    close: () => records.close(),
  };
}

const rec = (id: string | number, payload: Record<string, unknown>, updatedAt = T0) =>
  ({ id, updatedAt, payloadVersion: 1, payload }) as RecordWrite;
const metric = (key: string, isoDate: string, value: number, updatedAt = T0) =>
  rec(`${key}:${isoDate}`, { isoDate, metricKey: key, value }, updatedAt);

describe('webhook dispatch', () => {
  it('starts a new endpoint at the head and sends later changes thin and signed', async () => {
    const t = await setup({ cursorAtHead: false });
    try {
      await t.push('daily_metrics', [metric('rhr', '2026-11-30', 51)]);
      // No cursor yet: the first dispatch only takes the head, history is not replayed.
      await t.engine.tick();
      assert.equal(t.sent.length, 0);

      await t.push('daily_metrics', [metric('rhr', '2026-12-01', 50)]);
      await t.remove('daily_metrics', ['rhr:2026-11-30']);
      await t.engine.tick();
      assert.equal(t.sent.length, 1);
      const [sent] = t.sent;
      assert.equal(sent!.redirect, 'manual');
      assert.ok(
        verifyWebhook({
          body: sent!.body,
          headers: sent!.headers,
          secret: t.endpoint.secret,
          now: t.now(),
        }),
      );
      const event = t.bodies()[0]!;
      assert.equal(event.type, 'records.changed');
      assert.equal(event.data.collection, 'daily_metrics');
      assert.deepEqual(event.data.upserted, ['rhr:2026-12-01']);
      assert.deepEqual(event.data.deleted, ['rhr:2026-11-30']);
      assert.equal('records' in event.data, false);
      assert.equal(sent!.headers['webhook-id'], t.memory.deliveries()[0]!.id);
      assert.equal(t.memory.deliveries()[0]!.status, 'succeeded');
      // The range is a change feed cursor pair: reading from `to` finds nothing new.
      const after = await readChanges(t.records.client, { cursor: event.data.cursor.to });
      assert.deepEqual(after.data, []);
      const between = await readChanges(t.records.client, { cursor: event.data.cursor.from });
      assert.deepEqual(
        between.data.map((c) => c.id),
        ['rhr:2026-12-01', 'rhr:2026-11-30'],
      );
      // Nothing new: no delivery, no write.
      const idle = await t.engine.dispatch();
      assert.equal(idle[0]!.outcome, 'idle');
    } finally {
      t.close();
    }
  });

  it('coalesces per collection, splits at 500 ids and keeps a hidden score out', async () => {
    const t = await setup();
    try {
      await t.push('user_profile', [rec(1, { scoreDisplayMode: 'hide' })]);
      await t.engine.tick();
      t.sent.length = 0;
      await t.push(
        'heart_rate_minute',
        Array.from({ length: 501 }, (_, i) =>
          rec(`m${i}`, { minuteStartUtc: T0 + i * 60_000, bpm: 60 }),
        ),
      );
      await t.push('daily_metrics', [
        metric('rhr', '2026-12-01', 50),
        metric('ready_score', '2026-12-01', 70),
      ]);
      await t.engine.tick();
      const events = t.bodies();
      assert.deepEqual(
        events.map((e) => [e.data.collection, e.data.upserted.length]),
        [
          ['heart_rate_minute', 500],
          ['heart_rate_minute', 1],
          ['daily_metrics', 1],
        ],
      );
      assert.deepEqual(events[2]!.data.upserted, ['rhr:2026-12-01']);
      assert.ok(!t.sent.some((s) => s.body.includes('ready_score')));
    } finally {
      t.close();
    }
  });

  it('carries at most 100 records for an includeRecords endpoint and marks the rest truncated', async () => {
    const t = await setup({ endpoint: { includeRecords: true, collections: ['activities'] } });
    try {
      await t.push(
        'activities',
        Array.from({ length: 101 }, (_, i) => rec(`a${i}`, { startedAtUtc: T0 + i })),
      );
      await t.push('daily_metrics', [metric('rhr', '2026-12-01', 50)]);
      await t.engine.tick();
      const [event, ...rest] = t.bodies();
      assert.equal(rest.length, 0, 'only the subscribed collection');
      assert.equal(event!.data.records.length, 100);
      assert.equal(event!.data.recordsTruncated, true);
      assert.deepEqual(event!.data.records[0], {
        collection: 'activities',
        id: 'a0',
        updatedAt: T0,
        payloadVersion: 1,
        payload: { startedAtUtc: T0 },
      });
      const [delivery] = t.memory.deliveries();
      assert.equal(delivery!.holdsRecords, true);
    } finally {
      t.close();
    }
  });

  it('advances the cursor without deliveries when records.changed is not subscribed', async () => {
    const t = await setup({ endpoint: { events: ['data.wiped'] } });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      const [result] = await t.engine.dispatch();
      assert.equal(result!.outcome, 'committed');
      assert.equal(t.memory.deliveries().length, 0);
      const cursor = await t.memory.store.getCursor('ep1');
      assert.ok(cursor!.seq > 0);
    } finally {
      t.close();
    }
  });

  it('drains a backlog over several dispatches, never past rows it did not send', async () => {
    const t = await setup({ engine: { rowsPerDispatch: 2 } });
    try {
      await t.push(
        'activities',
        [1, 2, 3, 4, 5].map((i) => rec(`a${i}`, { startedAtUtc: T0 + i })),
      );
      const first = await t.engine.dispatch();
      assert.equal(first[0]!.hasMore, true);
      await t.engine.dispatch();
      await t.engine.dispatch();
      await t.engine.deliverDue();
      assert.deepEqual(
        t.bodies().flatMap((e) => e.data.upserted),
        ['a1', 'a2', 'a3', 'a4', 'a5'],
      );
    } finally {
      t.close();
    }
  });

  it('loses the commit, not the change, when the configuration changes in between', async () => {
    const t = await setup();
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      const getCursor = t.memory.store.getCursor.bind(t.memory.store);
      t.memory.store.getCursor = async (id) => {
        // A PATCH lands between the endpoint read and the commit.
        t.memory.updateEndpoint('ep1', { configRevision: 2, url: 'https://other.example/' });
        t.memory.store.getCursor = getCursor;
        return getCursor(id);
      };
      const [conflict] = await t.engine.dispatch();
      assert.equal(conflict!.outcome, 'conflict');
      assert.equal(t.memory.deliveries().length, 0);
      await t.engine.tick();
      assert.equal(t.sent.length, 1);
      assert.equal(t.sent[0]!.url, 'https://other.example/');
    } finally {
      t.close();
    }
  });
});

describe('webhook transitions', () => {
  it('purges on a wipe: old bodies never sent, one data.wiped, then changes of the new epoch', async () => {
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: () => new Response('', { status: 500 }),
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick(); // the first attempt fails, the delivery waits for its retry
      const [queued] = t.memory.deliveries();
      assert.equal(queued!.status, 'pending');

      await t.wipeRecords();
      const endpoint = (await t.memory.store.getEndpoint('ep1'))!;
      const wiped = buildDataWipedDelivery({ endpoint, wipeId: 'w1', now: t.now() })!;
      await t.engine.exclusive(() =>
        t.memory.store.purgeForWipe({ wipeId: 'w1', deliveries: [wiped] }),
      );
      const old = t.memory.deliveries().find((d) => d.id === queued!.id)!;
      assert.equal(old.status, 'cancelled');
      assert.equal(old.body, null);

      t.setResponder(() => new Response('ok'));
      t.sent.length = 0;
      await t.push('activities', [rec('b1', { startedAtUtc: T0 })]);
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      await t.engine.tick();
      await t.engine.tick();
      const events = t.bodies();
      assert.deepEqual(events.map((e) => e.type).sort(), ['data.wiped', 'records.changed']);
      assert.ok(!t.sent.some((s) => s.body.includes('"a1"')));
      assert.deepEqual(events.find((e) => e.type === 'records.changed')!.data.upserted, ['b1']);
      assert.equal(
        t.sent.find((s) => s.body.includes('data.wiped'))!.headers['webhook-id'],
        'wiped_ep1_w1',
      );

      // Recovery replays the purge after dispatch has resumed: a no-op, so the
      // new epoch's deliveries stand and nothing is sent again.
      const before = t.memory.deliveries();
      const cursor = await t.memory.store.getCursor('ep1');
      await t.memory.store.purgeForWipe({ wipeId: 'w1', deliveries: [wiped] });
      assert.deepEqual(t.memory.deliveries(), before);
      assert.deepEqual(await t.memory.store.getCursor('ep1'), cursor);
      const sentBefore = t.sent.length;
      await t.engine.tick();
      assert.equal(t.sent.length, sentBefore);
    } finally {
      t.close();
    }
  });

  it('asks for a resync when the epoch changed without a purge, and never sends the old epoch', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [old] = t.memory.deliveries();
      assert.equal(old!.status, 'pending');

      t.setResponder(() => new Response('ok'));
      t.sent.length = 0;
      await t.wipeRecords();
      await t.push('activities', [rec('b1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      await t.engine.deliverDue();
      const events = t.bodies();
      assert.deepEqual(events[0], {
        type: 'data.resync_required',
        timestamp: new Date(T0).toISOString(),
        data: { reason: 'epoch_changed' },
      });
      assert.deepEqual(events[1]!.data.upserted, ['b1']);
      assert.equal(events.length, 2);
      const refused = t.memory.deliveries().find((d) => d.id === old!.id)!;
      assert.equal(refused.status, 'cancelled');
      assert.equal(refused.lastError, 'cancelled: epoch_changed');
    } finally {
      t.close();
    }
  });

  it('asks for a resync when the Ready Score is hidden or shown again', async () => {
    const t = await setup();
    try {
      await t.push('daily_metrics', [metric('ready_score', '2026-12-01', 70)]);
      await t.engine.tick();
      for (const [mode, at] of [
        ['hide', T0 + 1],
        ['numbers', T0 + 2],
      ] as const) {
        t.sent.length = 0;
        await t.push('user_profile', [rec(1, { scoreDisplayMode: mode }, at)]);
        await t.engine.tick();
        const types = t.bodies().map((e) => [e.type, e.data.reason ?? e.data.collection]);
        assert.deepEqual(types, [
          ['data.resync_required', 'visibility_changed'],
          ['records.changed', 'user_profile'],
        ]);
      }
    } finally {
      t.close();
    }
  });

  it('asks for a resync when deletions it never sent were pruned while disabled', async () => {
    const t = await setup();
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      t.memory.updateEndpoint('ep1', { enabled: false });
      await t.remove('activities', ['a1']);
      await t.engine.tick();
      await t.records.client.batch(
        CHANGE_FEED_PRUNE_TOMBSTONES.map((sql) => ({ sql, args: [Date.now() + 60_000] })),
        'write',
      );
      t.memory.updateEndpoint('ep1', { enabled: true });
      t.sent.length = 0;
      await t.engine.tick();
      assert.deepEqual(
        t.bodies().map((e) => [e.type, e.data.reason]),
        [['data.resync_required', 'deletions_pruned']],
      );
      // Caught up: the next dispatch is idle.
      assert.equal((await t.engine.dispatch())[0]!.outcome, 'idle');
    } finally {
      t.close();
    }
  });
});

describe('webhook attempts', () => {
  it('retries on the schedule, then fails, without following redirects', async () => {
    const t = await setup({
      respond: () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      for (let attempt = 1; attempt < DELIVERY_SCHEDULE_MS.length; attempt++) {
        const [d] = t.memory.deliveries();
        assert.equal(d!.status, 'pending');
        assert.equal(d!.attempts, attempt);
        assert.equal(d!.lastStatusCode, 302);
        assert.equal(d!.nextAttemptAt, t.now() + DELIVERY_SCHEDULE_MS[attempt]!);
        t.advance(DELIVERY_SCHEDULE_MS[attempt]! - 1);
        assert.equal((await t.engine.deliverDue()).length, 0, 'not due a millisecond early');
        t.advance(1);
        await t.engine.deliverDue();
      }
      const [d] = t.memory.deliveries();
      assert.equal(d!.status, 'failed');
      assert.equal(d!.attempts, DELIVERY_SCHEDULE_MS.length);
      assert.equal(d!.nextAttemptAt, null);
      assert.ok(t.sent.every((s) => s.url === 'https://hooks.example/zyke'));
      // Every attempt is signed anew with the same id and body.
      assert.equal(new Set(t.sent.map((s) => s.headers['webhook-id'])).size, 1);
      assert.equal(new Set(t.sent.map((s) => s.body)).size, 1);
    } finally {
      t.close();
    }
  });

  it('keeps 4 KiB of an endless response and times out a silent one', async () => {
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(1024).fill(97));
          },
        }),
        { status: 200 },
      );
    const t = await setup({ respond: endless, engine: { timeoutMs: 100 } });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [ok] = t.memory.deliveries();
      assert.equal(ok!.status, 'succeeded');
      assert.equal(ok!.responseExcerpt!.length, RESPONSE_EXCERPT_BYTES);

      t.setResponder(
        (_s, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      );
      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const late = t.memory.deliveries().find((d) => d.id !== ok!.id)!;
      assert.equal(late.status, 'pending');
      assert.equal(late.lastError, 'timeout after 100 ms');
    } finally {
      t.close();
    }
  });

  it('refuses another revision or a purged body, and holds while disabled or held', async () => {
    let held = false;
    const t = await setup({
      respond: () => new Response('', { status: 503 }),
      engine: { hold: () => held },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const [d] = t.memory.deliveries();

      held = true;
      assert.equal((await t.engine.attempt(d!.id)).outcome, 'held');
      held = false;
      t.memory.updateEndpoint('ep1', { enabled: false });
      assert.equal((await t.engine.attempt(d!.id)).outcome, 'held');
      t.memory.updateEndpoint('ep1', { enabled: true });
      assert.equal(t.sent.length, 0);
      assert.equal(t.memory.deliveries()[0]!.attempts, 0, 'holding uses no attempt');

      t.memory.updateEndpoint('ep1', { configRevision: 2 });
      const refused = await t.engine.attempt(d!.id);
      assert.equal(refused.outcome, 'cancelled');
      assert.equal(refused.outcome === 'cancelled' && refused.reason, 'revision_changed');
      assert.equal(t.sent.length, 0);
    } finally {
      t.close();
    }
  });

  it('counts a refused target as a failed attempt without sending', async () => {
    const t = await setup({
      engine: {
        validateTarget: () => {
          throw new Error('private address');
        },
      },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      assert.equal(t.sent.length, 0);
      assert.equal(d!.attempts, 1);
      assert.equal(d!.lastError, 'target refused: private address');
    } finally {
      t.close();
    }
  });

  it('disables an endpoint failing for 5 days and clears the streak on success', async () => {
    const disabled: string[] = [];
    const t = await setup({
      respond: () => new Response('', { status: 500 }),
      engine: { onEndpointDisabled: (e) => void disabled.push(`${e.id}:${e.disabledReason}`) },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      assert.equal((await t.memory.store.getEndpoint('ep1'))!.failingSince, T0);

      t.setResponder(() => new Response('ok'));
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      await t.engine.tick();
      const healthy = (await t.memory.store.getEndpoint('ep1'))!;
      assert.equal(healthy.failingSince, null);
      assert.equal(healthy.lastSuccessAt, t.now());

      t.setResponder(() => new Response('', { status: 500 }));
      const start = t.now();
      for (const day of [0, 1, 2, 3, 4]) {
        await t.push('activities', [rec(`d${day}`, { startedAtUtc: T0 })]);
        await t.engine.tick();
        t.advance(DAY);
      }
      assert.equal((await t.memory.store.getEndpoint('ep1'))!.enabled, true);
      t.advance(start + AUTO_DISABLE_AFTER_MS - t.now());
      await t.push('activities', [rec('last', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const off = (await t.memory.store.getEndpoint('ep1'))!;
      assert.equal(off.enabled, false);
      assert.equal(off.disabledReason, 'failing');
      assert.deepEqual(disabled, ['ep1:failing']);
    } finally {
      t.close();
    }
  });

  it('signs with the previous secret too while it is still valid', async () => {
    const previous = generateWebhookSecret();
    const t = await setup({ endpoint: { previousSecret: previous, previousValidUntil: T0 + DAY } });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      t.advance(DAY);
      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [during, after] = t.sent;
      assert.equal(during!.headers['webhook-signature']!.split(' ').length, 2);
      assert.ok(
        verifyWebhook({ body: during!.body, headers: during!.headers, secret: previous, now: T0 }),
      );
      assert.equal(after!.headers['webhook-signature']!.split(' ').length, 1);
    } finally {
      t.close();
    }
  });

  it('prunes bodies and rows by age, never a pending delivery', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      t.setResponder(() => new Response('ok'));
      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      await t.engine.tick(); // a2 succeeds, a1 waits for its retry
      t.advance(10 * DAY);
      await t.memory.store.pruneDeliveries({ bodiesBefore: t.now(), rowsBefore: T0 });
      const byStatus = Object.fromEntries(t.memory.deliveries().map((d) => [d.status, d]));
      assert.notEqual(byStatus.pending!.body, null);
      assert.equal(byStatus.succeeded!.body, null);
      await t.memory.store.pruneDeliveries({ bodiesBefore: t.now(), rowsBefore: t.now() });
      assert.deepEqual(
        t.memory.deliveries().map((d) => d.status),
        ['pending'],
      );
    } finally {
      t.close();
    }
  });

  it('runs one tick at a time', async () => {
    const t = await setup();
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      const [a, b] = await Promise.all([t.engine.tick(), t.engine.tick()]);
      assert.equal(a, b);
      assert.equal(t.sent.length, 1);
    } finally {
      t.close();
    }
  });
});

describe('webhook send safety', () => {
  it('never sends a score body built while shown once the score is hidden', async () => {
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: () => new Response('', { status: 500 }),
    });
    try {
      await t.push('daily_metrics', [
        metric('ready_score', '2026-12-01', 70),
        metric('rhr', '2026-12-01', 50),
      ]);
      await t.engine.tick(); // fails, waits for its retry
      const [queued] = t.memory.deliveries();
      assert.equal(queued!.holdsScore, true);
      assert.equal(t.sent.length, 1);

      t.setResponder(() => new Response('ok'));
      await t.push('user_profile', [rec(1, { scoreDisplayMode: 'hide' })]);
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      // The retry is due before any dispatch has seen the new visibility.
      const [result] = await t.engine.deliverDue();
      assert.equal(result!.outcome, 'cancelled');
      assert.equal(result!.outcome === 'cancelled' && result!.reason, 'visibility_changed');
      const cancelled = t.memory.deliveries().find((d) => d.id === queued!.id)!;
      assert.equal(cancelled.body, null);
      assert.equal(t.sent.length, 1, 'not sent again');

      await t.engine.tick();
      assert.ok(!t.sent.slice(1).some((s) => s.body.includes('ready_score')));
      assert.equal(
        t.bodies().find((e) => e.type === 'data.resync_required')!.data.reason,
        'visibility_changed',
      );
    } finally {
      t.close();
    }
  });

  it('checks again after the asynchronous target check, before the body reaches the transport', async () => {
    let during: () => void | Promise<void> = () => undefined;
    const t = await setup({ engine: { validateTarget: () => during() } });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const [d1] = t.memory.deliveries();
      // A configuration change commits while the target is being checked.
      during = () =>
        t.memory.updateEndpoint('ep1', { configRevision: 2, url: 'https://other.example/' });
      const r1 = await t.engine.attempt(d1!.id);
      assert.equal(r1.outcome === 'cancelled' && r1.reason, 'revision_changed');

      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const d2 = t.memory.deliveries().find((d) => d.status === 'pending')!;
      assert.ok(d2);
      // A wipe purge commits meanwhile, outside the gate.
      during = async () => {
        during = () => undefined;
        await t.wipeRecords();
        await t.memory.store.purgeForWipe({ wipeId: 'w2', deliveries: [] });
      };
      const r2 = await t.engine.attempt(d2.id);
      // The purge cancelled it meanwhile: the recheck finds it no longer pending.
      assert.equal(r2.outcome, 'skipped');
      assert.equal(r2.delivery!.status, 'cancelled');
      assert.equal(r2.delivery!.body, null);
      assert.equal(t.sent.length, 0);
    } finally {
      t.close();
    }
  });

  it('lets a purge wait for the attempt in flight, and attempts wait for the purge', async () => {
    let release: () => void = () => undefined;
    const t = await setup({
      respond: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response('ok'));
        }),
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const order: string[] = [];
      const record = t.memory.store.recordAttempt.bind(t.memory.store);
      t.memory.store.recordAttempt = async (id, r) => {
        await record(id, r);
        order.push('recorded');
      };
      const sending = t.engine.deliverDue();
      while (t.sent.length === 0) await new Promise((r) => setImmediate(r));
      const purging = t.engine
        .exclusive(async () => {
          order.push('purge');
          await t.memory.store.purgeForWipe({ wipeId: 'w3', deliveries: [] });
        })
        .then(() => order.push('purged'));
      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(order, [], 'the purge waits for the request in flight');
      release();
      await Promise.all([sending, purging]);
      assert.deepEqual(order, ['recorded', 'purge', 'purged']);
    } finally {
      t.close();
    }
  });

  it('does not let a disabled endpoint fill the due batch', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('activities', [
        rec('a1', { startedAtUtc: T0 }),
        rec('a2', { startedAtUtc: T0 }),
      ]);
      await t.engine.dispatch();
      await t.push('daily_metrics', [metric('rhr', '2026-12-01', 50)]);
      await t.engine.dispatch();
      t.memory.updateEndpoint('ep1', { enabled: false });
      t.memory.addEndpoint(
        {
          ...(await t.memory.store.getEndpoint('ep1'))!,
          id: 'ep2',
          enabled: true,
          url: 'https://two.example/',
        },
        { epoch: (await t.memory.store.getCursor('ep1'))!.epoch, seq: 0, scoreHidden: false },
      );
      await t.engine.dispatch();
      t.setResponder(() => new Response('ok'));
      // ep1's rows are the oldest due, but cannot move: ep2 is still served.
      const results = await t.engine.deliverDue({ limit: 1 });
      assert.equal(results.length, 1);
      assert.equal(results[0]!.delivery!.endpointId, 'ep2');
      assert.equal(results[0]!.outcome, 'succeeded');
    } finally {
      t.close();
    }
  });

  it('reads the score visibility after every other await of the final check', async () => {
    let during: () => Promise<void> = async () => undefined;
    const t = await setup({
      endpoint: { includeRecords: true },
      engine: {
        hold: async () => {
          await during();
          return false;
        },
      },
    });
    try {
      await t.push('daily_metrics', [metric('ready_score', '2026-12-01', 70)]);
      await t.engine.dispatch();
      const [d] = t.memory.deliveries();
      assert.equal(d!.holdsScore, true);
      // The score is hidden while the final check (the second one) awaits the server's hold.
      let checks = 0;
      during = async () => {
        if (++checks === 2) await t.push('user_profile', [rec(1, { scoreDisplayMode: 'hide' })]);
      };
      const result = await t.engine.attempt(d!.id);
      assert.equal(result.outcome === 'cancelled' && result.reason, 'visibility_changed');
      assert.equal(t.sent.length, 0);
    } finally {
      t.close();
    }
  });

  it('cancels a score body when a hide commits in the exclusive section before the send', async () => {
    const t = await setup({ endpoint: { includeRecords: true } });
    try {
      await t.push('daily_metrics', [metric('ready_score', '2026-12-01', 70)]);
      await t.engine.dispatch();
      const [d] = t.memory.deliveries();
      let open: () => void = () => undefined;
      const opened = new Promise<void>((resolve) => (open = resolve));
      let entered = false;
      const hiding = t.engine.exclusive(async () => {
        entered = true;
        await opened;
        await t.push('user_profile', [rec(1, { scoreDisplayMode: 'hide' })]);
      });
      while (!entered) await new Promise((r) => setImmediate(r));
      // The first check passes (still shown); the send waits for the gate.
      const attempting = t.engine.attempt(d!.id);
      await new Promise((r) => setImmediate(r));
      open();
      await hiding;
      const result = await attempting;
      assert.equal(result.outcome === 'cancelled' && result.reason, 'visibility_changed');
      assert.equal(t.sent.length, 0);
    } finally {
      t.close();
    }
  });

  it('never lets a stalled target check or disable notification block a purge', async () => {
    let stallTarget = true;
    let notified = false;
    const t = await setup({
      respond: () => new Response('', { status: 500 }),
      engine: {
        timeoutMs: 300,
        validateTarget: () => (stallTarget ? new Promise<void>(() => undefined) : undefined),
        onEndpointDisabled: () => {
          notified = true;
          return new Promise<void>(() => undefined);
        },
      },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const [d] = t.memory.deliveries();

      // A purge that must finish well before the 300 ms timeout ends a stalled callback.
      const purgesAtOnce = () =>
        Promise.race([
          t.engine.exclusive(async () => 'purged'),
          new Promise((r) => setTimeout(() => r('blocked'), 100)),
        ]);

      // The target check hangs: a purge still runs at once, and the check times out.
      const attempting = t.engine.attempt(d!.id);
      await new Promise((r) => setImmediate(r));
      assert.equal(await purgesAtOnce(), 'purged');
      const r1 = await attempting;
      assert.equal(r1.outcome, 'retrying');
      assert.equal(r1.delivery!.lastError, 'target refused: no answer within 300 ms');
      assert.equal(t.sent.length, 0);

      // The disable notification hangs: the gate is free, and the attempt still ends.
      assert.ok(!notified);
      stallTarget = false;
      t.memory.updateEndpoint('ep1', { failingSince: T0 - AUTO_DISABLE_AFTER_MS });
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      const second = t.engine.attempt(d!.id);
      while (!notified) await new Promise((r) => setImmediate(r));
      assert.equal(await purgesAtOnce(), 'purged');
      const r2 = await second;
      assert.equal(r2.outcome, 'retrying');
      assert.equal((await t.memory.store.getEndpoint('ep1'))!.enabled, false);
    } finally {
      t.close();
    }
  });

  it('holds while the server hold does not answer in time', async () => {
    const t = await setup({
      engine: { timeoutMs: 50, hold: () => new Promise<boolean>(() => undefined) },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const [d] = t.memory.deliveries();
      const result = await t.engine.attempt(d!.id);
      assert.equal(result.outcome, 'held');
      assert.equal(result.delivery!.attempts, 0);
      assert.equal(t.sent.length, 0);
    } finally {
      t.close();
    }
  });

  it('holds everything without selecting rows while the server holds the owner', async () => {
    let held = true;
    const t = await setup({ engine: { hold: () => held } });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      assert.deepEqual(await t.engine.deliverDue(), []);
      held = false;
      assert.equal((await t.engine.deliverDue())[0]!.outcome, 'succeeded');
    } finally {
      t.close();
    }
  });
});

describe('webhook endpoint changes', () => {
  /** Applies a PATCH the way the route does: in the gate, through the management store. */
  async function patch(
    t: Awaited<ReturnType<typeof setup>>,
    changes: Parameters<typeof applyEndpointPatch>[1],
  ) {
    return t.engine.exclusive(async () => {
      const current = (await t.memory.store.getEndpoint('ep1'))!;
      const { next, configChanged } = applyEndpointPatch(current, changes, t.now());
      assert.ok(await t.memory.management.replaceEndpoint(next, current.configRevision));
      return { next, configChanged };
    });
  }

  it('builds a queued full-record range again, thin, for a new URL; the old body is never sent', async () => {
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: () => new Response('', { status: 500 }),
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0, note: 'private' })]);
      await t.engine.tick(); // fails, waits for its retry
      const [queued] = t.memory.deliveries();
      assert.equal(queued!.holdsRecords, true);
      const queuedCursor = (JSON.parse(queued!.body!) as SentEvent).data.cursor;

      const { next, configChanged } = await patch(t, {
        url: 'https://new.example/hook',
        includeRecords: false,
      });
      assert.equal(configChanged, true);
      assert.equal(next.configRevision, 2);
      const old = t.memory.deliveries().find((d) => d.id === queued!.id)!;
      assert.equal(old.status, 'cancelled');
      assert.equal(old.body, null);
      assert.equal((await t.memory.store.getCursor('ep1'))!.seq, queued!.cursorFrom);

      t.setResponder(() => new Response('ok'));
      t.sent.length = 0;
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      await t.engine.tick();
      assert.equal(t.sent.length, 1);
      assert.equal(t.sent[0]!.url, 'https://new.example/hook');
      const [event] = t.bodies();
      assert.equal(event!.type, 'records.changed');
      assert.deepEqual(event!.data.upserted, ['a1']);
      assert.equal(event!.data.records, undefined);
      assert.deepEqual(event!.data.cursor, queuedCursor, 'the same range, built again');
      assert.ok(!t.sent[0]!.body.includes('private'));
    } finally {
      t.close();
    }
  });

  it('keeps data.wiped across a change while subscribed, and drops it once unsubscribed', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      const queueWipe = async (wipeId: string) => {
        const endpoint = (await t.memory.store.getEndpoint('ep1'))!;
        const wiped = buildDataWipedDelivery({ endpoint, wipeId, now: t.now() })!;
        await t.engine.exclusive(() =>
          t.memory.store.purgeForWipe({ wipeId, deliveries: [wiped] }),
        );
        return wiped.id;
      };
      const first = await queueWipe('w1');
      await patch(t, { url: 'https://new.example/hook' });
      const kept = t.memory.deliveries().find((d) => d.id === first)!;
      assert.equal(kept.status, 'pending');
      assert.equal(kept.endpointRevision, 2);
      t.setResponder(() => new Response('ok'));
      await t.engine.deliverDue();
      assert.equal(t.sent.at(-1)!.url, 'https://new.example/hook');
      assert.equal(t.bodies().at(-1)!.type, 'data.wiped');

      t.setResponder(() => new Response('', { status: 500 }));
      const second = await queueWipe('w2');
      await t.engine.deliverDue();
      await patch(t, { events: ['records.changed'] });
      const dropped = t.memory.deliveries().find((d) => d.id === second)!;
      assert.equal(dropped.status, 'cancelled');
      assert.equal(dropped.body, null);
    } finally {
      t.close();
    }
  });

  it('keeps the revision for the description, disabling and re-enabling, and clears the failure streak', async () => {
    const t = await setup({
      endpoint: { enabled: false, disabledReason: 'failing', failingSince: T0 - 6 * DAY },
    });
    try {
      const { next, configChanged } = await patch(t, { description: 'n8n', enabled: true });
      assert.equal(configChanged, false);
      assert.equal(next.configRevision, 1);
      assert.equal(next.enabled, true);
      assert.equal(next.disabledReason, null);
      assert.equal(next.failingSince, null);
      const off = await patch(t, { enabled: false });
      assert.equal(off.next.disabledReason, 'user');
      assert.equal(off.configChanged, false);
      // The same lists in another order are no change.
      await patch(t, { collections: ['sleep_sessions', 'activities'] });
      const same = await patch(t, { collections: ['activities', 'sleep_sessions', 'activities'] });
      assert.equal(same.configChanged, false);
    } finally {
      t.close();
    }
  });

  it('asks for data:read only where a change reaches health data', () => {
    const thin = { includeRecords: false } as WebhookEndpoint;
    const full = { includeRecords: true } as WebhookEndpoint;
    assert.equal(changeNeedsDataRead(full, { created: true }), true);
    assert.equal(changeNeedsDataRead(thin, { created: true }), false);
    assert.equal(changeNeedsDataRead(full, { patch: { url: 'https://x.example' } }), true);
    assert.equal(changeNeedsDataRead(full, { patch: { enabled: true } }), true);
    assert.equal(changeNeedsDataRead(full, { patch: { events: ['data.wiped'] } }), true);
    assert.equal(changeNeedsDataRead(full, { patch: { enabled: false } }), false);
    assert.equal(changeNeedsDataRead(full, { patch: { description: 'x' } }), false);
    assert.equal(changeNeedsDataRead(thin, { patch: { url: 'https://x.example' } }), false);
  });

  it('sends a test once, also to a disabled endpoint, without touching why it is disabled', async () => {
    const t = await setup({
      endpoint: { enabled: false, disabledReason: 'user', failingSince: T0 - 6 * DAY },
      respond: () => new Response('', { status: 503 }),
    });
    try {
      const endpoint = (await t.memory.store.getEndpoint('ep1'))!;
      const d = buildTestDelivery({ endpoint, now: t.now() });
      assert.ok(await t.memory.store.queueDelivery(d));
      const result = await t.engine.attempt(d.id);
      assert.equal(result.outcome, 'failed');
      assert.equal(result.delivery!.nextAttemptAt, null);
      assert.equal(t.sent.length, 1);
      const after = (await t.memory.store.getEndpoint('ep1'))!;
      assert.equal(after.enabled, false);
      assert.equal(after.disabledReason, 'user');
      assert.equal(
        await t.memory.store.queueDelivery({ ...d, id: 'msg_x', endpointRevision: 9 }),
        false,
      );
    } finally {
      t.close();
    }
  });

  it('requeues a delivery only while it can still be sent, keeping its attempt count', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      t.advance(DAY);
      assert.ok(await t.memory.store.requeueDelivery(d!.id, { expectedRevision: 1, now: t.now() }));
      assert.equal((await t.memory.store.getDelivery(d!.id))!.nextAttemptAt, t.now());
      assert.equal((await t.memory.store.getDelivery(d!.id))!.attempts, 1);
      assert.equal(
        await t.memory.store.requeueDelivery(d!.id, { expectedRevision: 2, now: t.now() }),
        false,
      );
      await t.memory.store.cancelDelivery(d!.id, 'test');
      assert.equal(
        await t.memory.store.requeueDelivery(d!.id, { expectedRevision: 1, now: t.now() }),
        false,
      );
    } finally {
      t.close();
    }
  });

  it('pages the delivery log newest first', async () => {
    const t = await setup();
    try {
      for (const id of ['a1', 'a2', 'a3']) {
        await t.push('activities', [rec(id, { startedAtUtc: T0 })]);
        await t.engine.tick();
        t.advance(1000);
      }
      const first = await t.memory.store.listDeliveries('ep1', { limit: 2 });
      assert.equal(first.deliveries.length, 2);
      assert.ok(first.deliveries[0]!.createdAt > first.deliveries[1]!.createdAt);
      const second = await t.memory.store.listDeliveries('ep1', { limit: 2, after: first.next });
      assert.equal(second.deliveries.length, 1);
      assert.equal(second.next, null);
    } finally {
      t.close();
    }
  });
});

describe('webhook routes', () => {
  it('keeps a data.wiped an endpoint change moved while an attempt was preparing', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      const endpoint = (await t.memory.store.getEndpoint('ep1'))!;
      const wiped = buildDataWipedDelivery({ endpoint, wipeId: 'w1', now: t.now() })!;
      await t.engine.exclusive(() =>
        t.memory.store.purgeForWipe({ wipeId: 'w1', deliveries: [wiped] }),
      );
      // The preflight reads the delivery (revision 1), then a URL change
      // commits and moves it to revision 2, then the preflight reads the
      // endpoint (revision 2): a mixed view.
      const getEndpoint = t.memory.store.getEndpoint.bind(t.memory.store);
      let changeOnce = true;
      t.memory.store.getEndpoint = async (id) => {
        if (changeOnce) {
          changeOnce = false;
          await t.engine.exclusive(async () => {
            const current = (await getEndpoint(id))!;
            const { next } = applyEndpointPatch(current, { url: 'https://new.example/' }, t.now());
            assert.ok(await t.memory.management.replaceEndpoint(next, current.configRevision));
          });
        }
        return getEndpoint(id);
      };
      const result = await t.engine.attempt(wiped.id);
      assert.equal(result.outcome, 'held');
      const kept = (await t.memory.store.getDelivery(wiped.id))!;
      assert.equal(kept.status, 'pending');
      assert.equal(kept.endpointRevision, 2);

      t.setResponder(() => new Response('ok'));
      await t.engine.deliverDue();
      assert.equal(t.sent.length, 1);
      assert.equal(t.sent[0]!.url, 'https://new.example/');
      assert.equal(t.bodies()[0]!.type, 'data.wiped');
    } finally {
      t.close();
    }
  });

  it('hides every body when the wipe fence goes up while the log or a retry is read', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      let fence = false;
      const app = new Hono();
      app.route(
        '/',
        createWebhookRoutes({
          authorize: () => ({
            scopes: ['data:read', 'webhooks:read', 'webhooks:write'] as Scope[],
          }),
          open: () => ({
            store: t.memory.store,
            engine: t.engine,
            management: t.memory.management,
          }),
          redactBodies: () => fence,
          now: t.now,
        }),
      );
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      type Answer = { data: { body: unknown; responseExcerpt: unknown }[] };
      const before = (await (await app.request('/v1/webhooks/ep1/deliveries')).json()) as Answer;
      assert.notEqual(before.data[0]!.body, null);

      // The fence goes up while the page is being read.
      const list = t.memory.store.listDeliveries.bind(t.memory.store);
      t.memory.store.listDeliveries = async (...args) => {
        const page = await list(...args);
        fence = true;
        return page;
      };
      const during = (await (await app.request('/v1/webhooks/ep1/deliveries')).json()) as Answer;
      assert.equal(during.data[0]!.body, null);
      assert.equal(during.data[0]!.responseExcerpt, null);

      // And while a retry is being queued.
      fence = false;
      const requeue = t.memory.store.requeueDelivery.bind(t.memory.store);
      t.memory.store.requeueDelivery = async (...args) => {
        const ok = await requeue(...args);
        fence = true;
        return ok;
      };
      const retry = await app.request(`/v1/webhooks/ep1/deliveries/${d!.id}/retry`, {
        method: 'POST',
      });
      assert.equal(retry.status, 202);
      const retried = (await retry.json()) as { data: { body: unknown } };
      assert.equal(retried.data.body, null);
    } finally {
      t.close();
    }
  });

  it('builds the answer before a hide commits, or with the score redacted, while the fence is asked', async () => {
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: () => new Response('', { status: 500 }),
    });
    try {
      let answerFence: (fenced: boolean) => void = () => undefined;
      let asked = false;
      const app = new Hono();
      app.route(
        '/',
        createWebhookRoutes({
          authorize: () => ({
            scopes: ['data:read', 'webhooks:read', 'webhooks:write'] as Scope[],
          }),
          open: () => ({
            store: t.memory.store,
            engine: t.engine,
            management: t.memory.management,
          }),
          redactBodies: () =>
            new Promise<boolean>((resolve) => {
              asked = true;
              answerFence = resolve;
            }),
          now: t.now,
        }),
      );
      await t.push('daily_metrics', [metric('ready_score', '2026-12-01', 70)]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      assert.equal(d!.holdsScore, true);
      const settle = () => new Promise((r) => setTimeout(r, 10));

      for (const request of [
        () => app.request('/v1/webhooks/ep1/deliveries'),
        () => app.request(`/v1/webhooks/ep1/deliveries/${d!.id}/retry`, { method: 'POST' }),
      ]) {
        asked = false;
        await t.push('user_profile', [rec(1, { scoreDisplayMode: 'show' }, t.now())]);
        t.advance(1);
        const answering = request();
        while (!asked) await new Promise((r) => setImmediate(r));
        // A hide arrives while the fence is being asked: it waits for the answer.
        let hidden = false;
        // Profile writes run in the exclusive section, as the contract requires.
        const hiding = t.engine
          .exclusive(() => t.push('user_profile', [rec(1, { scoreDisplayMode: 'hide' }, t.now())]))
          .then(() => (hidden = true));
        await settle();
        assert.equal(hidden, false, 'the hide waits until the answer is built');
        answerFence(false);
        const res = await answering;
        await hiding;
        assert.ok(res.status === 200 || res.status === 202, String(res.status));
        // Built before the hide: the score was shown then, so it may be in it.
        assert.ok((await res.text()).includes('ready_score'));
        t.advance(1);
      }
    } finally {
      t.close();
    }
  });

  it('hides the bodies when the fence does not answer in time', async () => {
    const t = await setup();
    try {
      const app = new Hono();
      app.route(
        '/',
        createWebhookRoutes({
          authorize: () => ({ scopes: ['data:read', 'webhooks:read'] as Scope[] }),
          open: () => ({ store: t.memory.store, engine: t.engine }),
          redactBodies: () => new Promise<boolean>(() => undefined),
          redactTimeoutMs: 30,
        }),
      );
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const log = (await (await app.request('/v1/webhooks/ep1/deliveries')).json()) as {
        data: { body: unknown }[];
      };
      assert.equal(log.data.length, 1);
      assert.equal(log.data[0]!.body, null);
    } finally {
      t.close();
    }
  });

  it('retries a failed test of a disabled endpoint', async () => {
    const t = await setup({
      endpoint: { enabled: false, disabledReason: 'failing' },
      respond: () => new Response('', { status: 503 }),
    });
    try {
      const app = new Hono();
      app.route(
        '/',
        createWebhookRoutes({
          authorize: () => ({ scopes: ['webhooks:write', 'webhooks:read'] as Scope[] }),
          open: () => ({
            store: t.memory.store,
            engine: t.engine,
            management: t.memory.management,
          }),
          now: t.now,
        }),
      );
      const test = await app.request('/v1/webhooks/ep1/test', { method: 'POST' });
      const tested = (await test.json()) as { data: { id: string; status: string } };
      assert.equal(test.status, 202);
      assert.equal(tested.data.status, 'pending');
      assert.equal(t.sent.length, 0, 'queued, not sent within the request');
      await t.engine.tick();
      assert.equal(t.sent.length, 1);
      assert.equal((await t.memory.store.getDelivery(tested.data.id))!.status, 'failed');
      t.setResponder(() => new Response('ok'));
      const retry = await app.request(`/v1/webhooks/ep1/deliveries/${tested.data.id}/retry`, {
        method: 'POST',
      });
      assert.equal(retry.status, 202);
      await t.engine.tick();
      assert.equal(t.sent.length, 2);
      assert.equal((await t.memory.store.getDelivery(tested.data.id))!.status, 'succeeded');
      // A normal delivery of the disabled endpoint still waits.
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      assert.equal(t.sent.length, 2);
    } finally {
      t.close();
    }
  });

  it('answers the accepted, pending test even when a tick and a deletion race the answer', async () => {
    const t = await setup();
    try {
      const app = new Hono();
      let raced: Promise<unknown> | null = null;
      // Once the test is queued, the next read of it starts a tick and a deletion and gives
      // them time to finish before the route goes on.
      const store: WebhookStore = {
        ...t.memory.store,
        async getDelivery(id) {
          const d = await t.memory.store.getDelivery(id);
          if (raced === null && d?.eventType === 'webhook.test') {
            raced = Promise.all([
              t.engine.tick(),
              app.request('/v1/webhooks/ep1', { method: 'DELETE' }),
            ]);
            await new Promise((r) => setTimeout(r, 30));
            return t.memory.store.getDelivery(id);
          }
          return d;
        },
      };
      app.route(
        '/',
        createWebhookRoutes({
          authorize: () => ({ scopes: ['webhooks:write', 'webhooks:read'] as Scope[] }),
          open: () => ({ store, engine: t.engine, management: t.memory.management }),
          now: t.now,
        }),
      );
      const test = await app.request('/v1/webhooks/ep1/test', { method: 'POST' });
      const tested = (await test.json()) as { data: { eventType: string; status: string } };
      assert.equal(test.status, 202, JSON.stringify(tested));
      assert.equal(tested.data.eventType, 'webhook.test');
      assert.equal(tested.data.status, 'pending');
      assert.ok(raced, 'the race ran');
      await raced;
    } finally {
      t.close();
    }
  });

  it('never sends one delivery twice when a test and a tick attempt at once', async () => {
    let notified = 0;
    const t = await setup({
      endpoint: { failingSince: T0 - AUTO_DISABLE_AFTER_MS },
      respond: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return new Response('', { status: 500 });
      },
      engine: { onEndpointDisabled: () => void notified++ },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const endpoint = (await t.memory.store.getEndpoint('ep1'))!;
      const test = buildTestDelivery({ endpoint, now: t.now() });
      assert.ok(await t.memory.store.queueDelivery(test));
      // The route's attempt is still waiting for its answer when the tick selects the test too.
      await Promise.all([t.engine.attempt(test.id), t.engine.tick()]);
      const ids = t.sent.map((r) => r.headers['webhook-id']);
      assert.equal(new Set(ids).size, ids.length, `sent twice: ${ids.join(', ')}`);
      assert.equal(notified, 1);
    } finally {
      t.close();
    }
  });

  it('answers the secret even when the creation notice fails, and checks the scope before the URL', async () => {
    const t = await setup();
    try {
      const errors: unknown[] = [];
      const checked: string[] = [];
      const app = new Hono();
      app.route(
        '/',
        createWebhookRoutes({
          authorize: (c) => ({
            scopes: (c.req.header('x-scopes') ?? '').split(',') as Scope[],
          }),
          open: () => ({
            store: t.memory.store,
            engine: t.engine,
            management: t.memory.management,
          }),
          validateUrl: (url) => void checked.push(url),
          onEndpointCreated: () => {
            throw new Error('mail down');
          },
          onError: (err) => void errors.push(err),
        }),
      );
      const create = (scopes: string, body: unknown) =>
        app.request('/v1/webhooks', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-scopes': scopes },
          body: JSON.stringify(body),
        });

      const res = await create('webhooks:write', { url: 'https://a.example/hook' });
      const body = (await res.json()) as { data: { secret: string } };
      assert.equal(res.status, 201);
      assert.match(body.data.secret, /^whsec_/);
      assert.equal(errors.length, 1);

      const refused = await create('webhooks:write', {
        url: 'https://internal.example/hook',
        includeRecords: true,
      });
      assert.equal(refused.status, 403);
      assert.deepEqual(checked, ['https://a.example/hook'], 'the URL was never looked at');
    } finally {
      t.close();
    }
  });
});
