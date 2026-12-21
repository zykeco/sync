import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  accessOfGroups,
  FULL_ACCESS,
  OPTIONAL_SHARING_GROUPS,
  SHARE_EVERYTHING,
  SHARING_GROUPS,
  type RecordWrite,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import {
  accessCovers,
  applyEndpointPatch,
  apiErrorResponse,
  buildDataWipedDelivery,
  buildSharingResyncDelivery,
  changeNeedsDataRead,
  createMemoryWebhookStore,
  createWebhookEngine,
  createWebhookRoutes,
  DELIVERY_SCHEDULE_MS,
  endpointAccess,
  endpointGroups,
  endpointRequiredAccess,
  generateWebhookSecret,
  hasScope,
  initialCursor,
  RESYNC_REASONS,
  scopesCoverEndpoint,
  scopesCoverGroups,
  type Principal,
  type Scope,
  type WebhookEndpoint,
  type WebhookEngineDeps,
} from '../src/index.js';
import { decodeFeedCursor } from '../src/cursor.js';
import { createTestStore, pushRecords } from './harness.js';

const T0 = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;

const custom = (...groups: string[]): SharingManifest =>
  ({ v: 1, mode: 'custom', groups }) as SharingManifest;

interface SentEvent {
  type: string;
  data: {
    collection?: string;
    upserted: unknown[];
    deleted: unknown[];
    records?: { id: unknown; payload: Record<string, unknown> }[];
    reason?: string;
    cursor?: { from: string; to: string };
  };
}

type Responder = (body: string, signal: AbortSignal) => Response | Promise<Response>;

/** One owner: a records store, the reference webhook store, an engine with a driven fence and manifest. */
async function setup(
  options: {
    endpoint?: Partial<WebhookEndpoint>;
    respond?: Responder;
    engine?: Partial<WebhookEngineDeps>;
    fence?: boolean;
  } = {},
) {
  const records = await createTestStore();
  const memory = createMemoryWebhookStore();
  let clock = T0;
  const sent: string[] = [];
  let respond: Responder = options.respond ?? (() => new Response('echo', { status: 200 }));
  let manifest: SharingManifest = SHARE_EVERYTHING;
  let fenced = false;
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
  memory.addEndpoint(endpoint, await initialCursor(records.client));
  const engine = createWebhookEngine({
    store: memory.store,
    openRecords: () => records.client,
    now: () => clock,
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(String(init.body));
      return respond(String(init.body), init.signal!);
    }) as typeof fetch,
    sharingOf: () => manifest,
    ...(options.fence === false ? {} : { sharingFenced: () => fenced }),
    ...options.engine,
  });
  return {
    records,
    memory,
    engine,
    endpoint,
    sent,
    now: () => clock,
    advance(ms: number) {
      clock += ms;
    },
    setManifest(next: SharingManifest) {
      manifest = next;
    },
    setFence(up: boolean) {
      fenced = up;
    },
    setResponder(r: Responder) {
      respond = r;
    },
    push: (collection: string, rows: RecordWrite[]) =>
      pushRecords(records.client, collection, rows),
    async remove(collection: string, ids: (string | number)[]) {
      await records.client.batch(
        ids.map((id) => ({
          sql: 'DELETE FROM records WHERE collection = ? AND id = ?',
          args: [collection, id],
        })),
        'write',
      );
    },
    bodies: () => sent.map((b) => JSON.parse(b) as SentEvent),
    close: () => records.close(),
  };
}

const rec = (id: string | number, payload: Record<string, unknown>, updatedAt = T0) =>
  ({ id, updatedAt, payloadVersion: 1, payload }) as RecordWrite;
const metric = (key: string, isoDate: string, value: number) =>
  rec(`${key}:${isoDate}`, { isoDate, metricKey: key, value });
const night = (id: string) =>
  rec(id, {
    startUtc: T0,
    durationMin: 480,
    sleepMeanStress: 31,
    sleepStressBurden: 0.2,
    sleepScore: 81,
  });

/** The `/v1/webhooks` routes over a setup, with tokens that are their scopes (`a,b`). */
function routes(t: Awaited<ReturnType<typeof setup>>) {
  const app = new Hono();
  app.route(
    '/',
    createWebhookRoutes<Principal>({
      authorize: (c, scope) => {
        const header = c.req.header('authorization') ?? '';
        const scopes = header
          .replace(/^Bearer /, '')
          .split(',')
          .filter(Boolean) as Scope[];
        if (scopes.length === 0) return apiErrorResponse(401, 'unauthorized', 'no token');
        if (scope !== null && !hasScope(scopes, scope)) {
          return apiErrorResponse(403, 'insufficient_scope', `needs ${scope}`);
        }
        return { scopes };
      },
      open: () => ({ store: t.memory.store, engine: t.engine, management: t.memory.management }),
      now: t.now,
    }),
  );
  return (method: string, path: string, scopes: readonly Scope[], body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${scopes.join(',')}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

async function code(res: Response): Promise<[number, string | undefined]> {
  const body = (await res.json()) as { code?: string };
  return [res.status, body.code];
}

describe('webhook sharing: endpoint groups and scopes', () => {
  it('derives the groups of an endpoint from its collections, embedded groups included', () => {
    assert.deepEqual(endpointGroups({ groups: null, collections: ['sleep_sessions'] }), [
      'scores',
      'sleep',
      'stress',
    ]);
    assert.deepEqual(endpointGroups({ groups: null, collections: null }), [...SHARING_GROUPS]);
    assert.deepEqual(endpointGroups({ groups: ['stress', 'sleep'], collections: null }), [
      'sleep',
      'stress',
    ]);
    // Bodies of a legacy endpoint: everything its collections hold.
    assert.equal(endpointAccess({ groups: null }), FULL_ACCESS);
    assert.deepEqual(endpointAccess({ groups: ['sleep'] }), accessOfGroups(['sleep']));
    // What a caller must cover: a metric collection may hold keys of no group.
    assert.equal(
      endpointRequiredAccess({ groups: null, collections: ['daily_metrics'] }),
      FULL_ACCESS,
    );
    assert.equal(endpointRequiredAccess({ groups: null, collections: null }), FULL_ACCESS);
    assert.deepEqual(endpointRequiredAccess({ groups: null, collections: ['activities'] }), {
      all: false,
      groups: new Set(['basics', 'scores', 'heart_rate_minute', 'activity']),
    });
  });

  it('needs scopes covering every group of a record-bearing endpoint', () => {
    const sleepOnly: Scope[] = ['data:read:sleep'];
    const nights = { groups: null, collections: ['sleep_sessions'] as const };
    assert.equal(
      scopesCoverEndpoint(sleepOnly, { ...nights, collections: ['sleep_sessions'] }),
      false,
    );
    assert.equal(
      scopesCoverEndpoint(['data:read:sleep', 'data:read:stress', 'data:read:scores'], {
        groups: null,
        collections: ['sleep_sessions'],
      }),
      true,
    );
    assert.equal(
      scopesCoverEndpoint(sleepOnly, { groups: ['sleep'], collections: ['sleep_sessions'] }),
      true,
    );
    assert.equal(scopesCoverEndpoint(['data:read'], { groups: null, collections: null }), true);
    assert.equal(
      scopesCoverEndpoint(['webhooks:write'], { groups: ['sleep'], collections: null }),
      false,
    );
    // Every group scope is not data:read: a metric collection may hold keys of no group.
    const everyGroup = SHARING_GROUPS.filter((g) => g !== 'basics').map(
      (g) => `data:read:${g}` as Scope,
    );
    assert.equal(
      scopesCoverEndpoint(everyGroup, { groups: null, collections: ['daily_metrics'] }),
      false,
    );
    assert.equal(accessCovers(accessOfGroups(['sleep']), accessOfGroups(['sleep'])), true);
    assert.equal(accessCovers(null, accessOfGroups([])), false);
    assert.equal(scopesCoverGroups(['data:read:heart'], ['heart', 'basics']), true);
    assert.equal(scopesCoverGroups(['data:read:heart'], ['sleep']), false);
    assert.equal(scopesCoverGroups(['webhooks:read'], []), false);
  });

  it('treats a change of groups as a configuration change that needs the scopes', () => {
    const base = { includeRecords: true, groups: null, collections: null } as WebhookEndpoint;
    const { next, configChanged } = applyEndpointPatch(
      { ...base, configRevision: 3, url: 'https://a.example', events: null },
      { groups: ['stress', 'sleep', 'sleep'] },
      T0,
    );
    assert.equal(configChanged, true);
    assert.equal(next.configRevision, 4);
    assert.deepEqual(next.groups, ['sleep', 'stress']);
    const same = applyEndpointPatch(next, { groups: ['stress', 'sleep'] }, T0);
    assert.equal(same.configChanged, false);
    assert.equal(changeNeedsDataRead(next, { patch: { groups: ['sleep'] } }), true);
    assert.ok(RESYNC_REASONS.includes('sharing_changed'));
  });
});

describe('webhook sharing: bodies', () => {
  it('never carries stress values on an endpoint narrowed to sleep', async () => {
    const t = await setup({
      endpoint: { includeRecords: true, collections: ['sleep_sessions'], groups: ['sleep'] },
    });
    try {
      await t.push('sleep_sessions', [night('n1')]);
      await t.engine.tick();
      const [event] = t.bodies();
      const payload = event!.data.records![0]!.payload;
      assert.equal(payload.sleepMeanStress, null);
      assert.equal(payload.sleepStressBurden, null);
      assert.equal(payload.sleepScore, null);
      assert.equal(payload.durationMin, 480);
      assert.ok(!t.sent[0]!.includes('31'));
      const [delivery] = t.memory.deliveries();
      assert.deepEqual(delivery!.groups, ['sleep']);
      assert.equal(delivery!.holdsRecords, true);
    } finally {
      t.close();
    }
  });

  it('builds bodies for what the user shares: rows, ids and embedded fields', async () => {
    const t = await setup({ endpoint: { includeRecords: true } });
    try {
      t.setManifest(custom('sleep', 'heart'));
      await t.push('sleep_sessions', [night('n1')]);
      await t.push('daily_stress_burden', [
        rec('2026-12-01', { isoDate: '2026-12-01', burden: 3 }),
      ]);
      await t.push('daily_metrics', [
        metric('rhr', '2026-12-01', 50),
        metric('stress_mean', '2026-12-01', 33),
        metric('mystery_key', '2026-12-01', 1),
      ]);
      await t.engine.tick();
      const events = t.bodies();
      assert.deepEqual(
        events.map((e) => e.data.collection),
        ['sleep_sessions', 'daily_metrics'],
      );
      const nights = events[0]!.data.records![0]!.payload;
      assert.equal(nights.sleepMeanStress, null);
      assert.equal(nights.sleepScore, null);
      assert.deepEqual(events[1]!.data.upserted, ['rhr:2026-12-01']);
      assert.ok(!t.sent.join('').includes('stress_mean'));
      assert.ok(
        !t.sent.join('').includes('mystery_key'),
        'a key of no group needs everything shared',
      );
      assert.deepEqual(
        t.memory.deliveries().map((d) => d.groups),
        [['sleep'], ['heart']],
      );
      // The feed cursors are bound to the body's access, as a reader's are.
      const cursor = decodeFeedCursor(events[1]!.data.cursor!.from);
      assert.equal(cursor.access, 'basics.heart.sleep');
    } finally {
      t.close();
    }
  });

  it('never names a withheld record in a thin event, deletions included', async () => {
    const t = await setup();
    try {
      await t.push('daily_metrics', [
        metric('stress_mean', '2026-12-01', 33),
        metric('rhr', '2026-12-01', 50),
      ]);
      await t.engine.tick();
      assert.deepEqual(t.memory.deliveries()[0]!.groups, ['heart', 'stress']);
      t.sent.length = 0;
      t.setManifest(custom('heart'));
      await t.remove('daily_metrics', ['stress_mean:2026-12-01']);
      await t.push('daily_metrics', [metric('rhr', '2026-12-02', 49)]);
      await t.engine.tick();
      const [event, ...rest] = t.bodies();
      assert.equal(rest.length, 0);
      assert.deepEqual(event!.data.upserted, ['rhr:2026-12-02']);
      assert.deepEqual(event!.data.deleted, []);
      // A withheld change alone sends nothing, and the cursor still moves past it.
      t.sent.length = 0;
      await t.remove('daily_metrics', ['stress_mean:2026-12-02']);
      await t.push('daily_stress_burden', [rec('2026-12-03', { burden: 1 })]);
      const [result] = await t.engine.dispatch();
      assert.equal(result!.outcome, 'committed');
      assert.equal(result!.deliveries, 0);
      const idle = await t.engine.dispatch();
      assert.equal(idle[0]!.outcome, 'idle');
    } finally {
      t.close();
    }
  });

  it('marks a body naming an id of no group as needing full access, not as every group', async () => {
    const t = await setup();
    try {
      await t.push('daily_metrics', [rec(7, { metricKey: 'legacy', value: 1 })]);
      await t.engine.dispatch();
      assert.equal(t.memory.deliveries()[0]!.groups, null);
    } finally {
      t.close();
    }
  });

  it('never puts a row of no group into a body for a custom manifest, even one listing every group', async () => {
    for (const includeRecords of [false, true]) {
      const t = await setup({ endpoint: { includeRecords } });
      try {
        t.setManifest(custom(...SHARING_GROUPS));
        await t.push('daily_metrics', [
          rec(7, { metricKey: 'legacy', value: 1 }),
          metric('rhr', '2026-12-01', 50),
        ]);
        await t.remove('daily_metrics', [7]);
        await t.engine.dispatch();
        const [d, ...rest] = t.memory.deliveries();
        assert.equal(rest.length, 0);
        const event = JSON.parse(d!.body!) as SentEvent;
        assert.deepEqual(event.data.upserted, ['rhr:2026-12-01']);
        assert.deepEqual(event.data.deleted, []);
        assert.deepEqual(d!.groups, ['heart']);
      } finally {
        t.close();
      }
    }
  });

  it("names the old app's upserts and deletions to a scoped thin endpoint by their metric key", async () => {
    const t = await setup({ endpoint: { groups: ['stress'] } });
    try {
      await t.push('daily_metrics', [
        rec(5, { metricKey: 'stress_level', value: 3 }),
        rec(6, { metricKey: 'rhr', value: 50 }),
      ]);
      await t.engine.dispatch();
      const upserts = t.memory
        .deliveries()
        .map((d) => [(JSON.parse(d.body!) as SentEvent).data.upserted, d.groups]);
      assert.deepEqual(upserts, [[[5], ['stress']]]);
      // The key classifies the row; it never travels in the body.
      const body = t.memory.deliveries()[0]!.body!;
      assert.ok(!/metric_?key/i.test(body), body);
      const before = t.memory.deliveries().length;
      await t.remove('daily_metrics', [5, 6]);
      await t.engine.dispatch();
      const deletions = t.memory
        .deliveries()
        .slice(before)
        .map((d) => [(JSON.parse(d.body!) as SentEvent).data.deleted, d.groups]);
      assert.deepEqual(deletions, [[[5], ['stress']]]);
    } finally {
      t.close();
    }
  });

  it("marks a thin body naming an old app's Ready Score row as holding a score", async () => {
    const t = await setup();
    try {
      await t.push('daily_metrics', [rec(8, { metricKey: 'ready_score', value: 70 })]);
      await t.engine.dispatch();
      const [d, ...rest] = t.memory.deliveries();
      assert.equal(rest.length, 0);
      assert.deepEqual((JSON.parse(d!.body!) as SentEvent).data.upserted, [8]);
      assert.equal(d!.holdsScore, true);
      assert.deepEqual(d!.groups, ['scores']);
    } finally {
      t.close();
    }
  });

  it('dispatches nothing when the manifest cannot be read', async () => {
    const t = await setup({
      engine: {
        sharingOf: () => {
          throw new Error('policy store down');
        },
      },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      const [result] = await t.engine.dispatch();
      assert.equal(result!.outcome, 'error');
      assert.equal(t.memory.deliveries().length, 0);
    } finally {
      t.close();
    }
  });
});

describe('webhook sharing: the fence', () => {
  it('dispatches nothing and puts attempts back unchanged while the fence is up', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [queued] = t.memory.deliveries();
      assert.equal(queued!.attempts, 1);
      t.setFence(true);
      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      assert.deepEqual(await t.engine.dispatch(), []);
      assert.equal(t.memory.deliveries().length, 1);
      t.advance(DELIVERY_SCHEDULE_MS[1]!);
      assert.deepEqual(await t.engine.deliverDue(), []);
      const held = await t.engine.attempt(queued!.id);
      assert.equal(held.outcome, 'held');
      assert.equal(t.sent.length, 1);
      assert.deepEqual(await t.memory.store.getDelivery(queued!.id), queued);

      t.setFence(false);
      t.setResponder(() => new Response('ok'));
      await t.engine.tick();
      assert.deepEqual(
        t.bodies().flatMap((e) => e.data.upserted),
        ['a1', 'a1', 'a2'],
      );
    } finally {
      t.close();
    }
  });

  it('checks the fence after loading the body, right before the send', async () => {
    const t = await setup();
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const [queued] = t.memory.deliveries();
      // The fence goes up between the preflight and the final check.
      const getDelivery = t.memory.store.getDelivery.bind(t.memory.store);
      let reads = 0;
      t.memory.store.getDelivery = async (id) => {
        if (++reads === 3) t.setFence(true);
        return getDelivery(id);
      };
      const result = await t.engine.attempt(queued!.id);
      assert.equal(result.outcome, 'held');
      assert.equal(t.sent.length, 0);
      assert.equal((await getDelivery(queued!.id))!.attempts, 0);
    } finally {
      t.close();
    }
  });

  it('counts a fence that cannot be read as up', async () => {
    const t = await setup({
      engine: {
        timeoutMs: 20,
        sharingFenced: () => new Promise<boolean>(() => undefined),
      },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      assert.deepEqual(await t.engine.dispatch(), []);
      assert.equal(await t.engine.sharingFenced(), true);
    } finally {
      t.close();
    }
  });

  it('lets a drain wait for the send in flight, which stores no excerpt, and sends nothing else', async () => {
    let release: () => void = () => undefined;
    let started: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => (started = resolve));
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: async () => {
        started();
        await new Promise<void>((resolve) => (release = resolve));
        return new Response('{"echo":"stress 31"}', { status: 200 });
      },
    });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const attempt = t.engine.attempt(t.memory.deliveries()[0]!.id);
      await inFlight;
      t.setFence(true);
      let drained = false;
      const drain = t.engine.drainUser().then(() => (drained = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(drained, false, 'the drain waits for the attempt in flight');
      release();
      await attempt;
      await drain;
      const [done] = t.memory.deliveries();
      assert.equal(done!.status, 'succeeded');
      assert.equal(done!.lastStatusCode, 200);
      assert.equal(done!.responseExcerpt, null, 'no excerpt once the fence is up');

      t.setResponder(() => new Response('ok'));
      await t.push('activities', [rec('a2', { startedAtUtc: T0 })]);
      await t.engine.tick();
      assert.equal(t.sent.length, 1, 'nothing else while the fence is up');
    } finally {
      t.close();
    }
  });

  it('lets a drain wait for a dispatch in flight', async () => {
    const t = await setup();
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      let release: () => void = () => undefined;
      const getCursor = t.memory.store.getCursor.bind(t.memory.store);
      t.memory.store.getCursor = async (id) => {
        await new Promise<void>((resolve) => (release = resolve));
        return getCursor(id);
      };
      const dispatch = t.engine.dispatch();
      await new Promise((resolve) => setTimeout(resolve, 5));
      t.setFence(true);
      let drained = false;
      const drain = t.engine.drainUser().then(() => (drained = true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(drained, false);
      release();
      await dispatch;
      await drain;
      assert.equal(t.memory.deliveries().length, 1, 'the dispatch begun before the fence commits');
    } finally {
      t.close();
    }
  });
});

describe('webhook sharing: the purge', () => {
  it('deletes record-bearing bodies and excerpts in every state, rewinds and asks once for a resync', async () => {
    const t = await setup({ endpoint: { includeRecords: true } });
    try {
      // A succeeded and a failed record-bearing delivery.
      await t.push('daily_metrics', [metric('stress_mean', '2026-12-01', 33)]);
      await t.engine.tick();
      t.setResponder(() => new Response('{"echo":true}', { status: 500 }));
      await t.push('daily_metrics', [metric('stress_mean', '2026-12-02', 34)]);
      await t.engine.tick();
      for (const ms of DELIVERY_SCHEDULE_MS.slice(1)) {
        t.advance(ms);
        await t.engine.deliverDue();
      }
      // A pending one, and a pending data.wiped that must stay.
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.dispatch();
      const endpoint = (await t.memory.store.getEndpoint('ep1'))!;
      const wiped = buildDataWipedDelivery({ endpoint, wipeId: 'w0', now: t.now() })!;
      await t.memory.store.queueDelivery(wiped);
      const [succeeded, failed, pending] = t.memory.deliveries();
      assert.equal(succeeded!.status, 'succeeded');
      assert.equal(failed!.status, 'failed');
      assert.equal(pending!.status, 'pending');
      assert.ok(succeeded!.responseExcerpt !== null && failed!.responseExcerpt !== null);
      const before = (await t.memory.store.getCursor('ep1'))!;

      t.setManifest(custom('heart', 'activity'));
      await t.engine.purgeForSharing({ revision: 4, manifest: custom('heart', 'activity') });
      const after = t.memory.deliveries();
      for (const d of after.filter((d) => d.eventType === 'records.changed')) {
        assert.equal(d.body, null);
        assert.equal(d.responseExcerpt, null);
      }
      assert.equal(after.find((d) => d.id === pending!.id)!.status, 'cancelled');
      assert.equal(after.find((d) => d.id === wiped.id)!.status, 'pending');
      assert.notEqual(after.find((d) => d.id === wiped.id)!.body, null);
      const cursor = (await t.memory.store.getCursor('ep1'))!;
      assert.equal(cursor.seq, pending!.cursorFrom);
      assert.ok(cursor.seq < before.seq);
      const resync = after.filter((d) => d.eventType === 'data.resync_required');
      assert.deepEqual(
        resync.map((d) => d.id),
        ['resync_sharing_ep1_4'],
      );

      // Idempotent: a rerun under the fence queues nothing twice.
      await t.engine.purgeForSharing({ revision: 4, manifest: custom('heart', 'activity') });
      assert.equal(t.memory.deliveries().length, after.length);
      // A delivery without data stays, whatever groups an older row claims.
      const legacy = { ...wiped, id: 'wiped_legacy', groups: [...SHARING_GROUPS] };
      await t.memory.store.queueDelivery(legacy);
      await t.engine.purgeForSharing({ revision: 5, manifest: custom('heart', 'activity') });
      const kept = (await t.memory.store.getDelivery('wiped_legacy'))!;
      assert.equal(kept.status, 'pending');
      assert.notEqual(kept.body, null);

      // Retrying a purged delivery: 410.
      const call = routes(t);
      for (const d of [succeeded!, failed!]) {
        assert.deepEqual(
          await code(
            await call('POST', `/v1/webhooks/ep1/deliveries/${d.id}/retry`, [
              'data:read',
              'webhooks:write',
            ]),
          ),
          [410, 'delivery_expired'],
        );
      }

      // The range is built again under the new policy, with the resync.
      t.setResponder(() => new Response('ok'));
      t.sent.length = 0;
      await t.engine.tick();
      const types = t.bodies().map((e) => [e.type, e.data.reason ?? e.data.collection]);
      assert.deepEqual(types.sort(), [
        ['data.resync_required', 'sharing_changed'],
        ['data.resync_required', 'sharing_changed'],
        ['data.wiped', undefined],
        ['data.wiped', undefined],
        ['records.changed', 'activities'],
      ]);
      assert.ok(!t.sent.join('').includes('stress_mean'));
    } finally {
      t.close();
    }
  });

  it('purges thin bodies only where their ids name a withheld group', async () => {
    const t = await setup({ respond: () => new Response('ok') });
    try {
      await t.push('daily_metrics', [metric('stress_mean', '2026-12-01', 33)]);
      await t.engine.tick();
      await t.push('daily_metrics', [metric('rhr', '2026-12-01', 50)]);
      await t.engine.tick();
      const [stress, heart] = t.memory.deliveries();
      await t.memory.store.purgeForSharing({
        revision: 1,
        manifest: custom('heart'),
        deliveries: [buildSharingResyncDelivery({ endpoint: t.endpoint, revision: 1, now: T0 })!],
      });
      assert.equal((await t.memory.store.getDelivery(stress!.id))!.body, null);
      assert.notEqual((await t.memory.store.getDelivery(heart!.id))!.body, null);
      assert.equal((await t.memory.store.getDelivery(heart!.id))!.responseExcerpt, null);
    } finally {
      t.close();
    }
  });

  it('never sends a body naming a group no longer shared, even without a fence', async () => {
    const t = await setup({ fence: false, respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('daily_metrics', [metric('stress_mean', '2026-12-01', 33)]);
      await t.engine.tick();
      t.setManifest(custom('heart'));
      t.setResponder(() => new Response('ok'));
      t.advance(DAY);
      const [result] = await t.engine.deliverDue();
      assert.equal(result!.outcome, 'cancelled');
      assert.equal(t.sent.length, 1);
    } finally {
      t.close();
    }
  });
});

describe('webhook sharing: routes', () => {
  it('creates and changes a record-bearing endpoint only with scopes covering its groups', async () => {
    const t = await setup();
    try {
      const call = routes(t);
      const sleepWriter: Scope[] = ['data:read:sleep', 'webhooks:write'];
      const url = 'https://a.example/hook';
      assert.deepEqual(
        await code(
          await call('POST', '/v1/webhooks', sleepWriter, {
            url,
            collections: ['sleep_sessions'],
            includeRecords: true,
          }),
        ),
        [403, 'insufficient_scope'],
      );
      const created = await call('POST', '/v1/webhooks', sleepWriter, {
        url,
        collections: ['sleep_sessions'],
        groups: ['sleep'],
        includeRecords: true,
      });
      const body = (await created.json()) as { data: { id: string; groups: unknown } };
      assert.equal(created.status, 201);
      assert.deepEqual(body.data.groups, ['sleep']);
      const id = body.data.id;
      assert.deepEqual(
        await code(await call('PATCH', `/v1/webhooks/${id}`, sleepWriter, { groups: null })),
        [403, 'insufficient_scope'],
      );
      assert.deepEqual(
        await code(
          await call('PATCH', `/v1/webhooks/${id}`, sleepWriter, { groups: ['sleep', 'stress'] }),
        ),
        [403, 'insufficient_scope'],
      );
      const ok = await call('PATCH', `/v1/webhooks/${id}`, ['data:read', 'webhooks:write'], {
        groups: ['sleep', 'stress'],
      });
      assert.equal(ok.status, 200);
      // Thin endpoints need no data scope, groups or not.
      const thin = await call('POST', '/v1/webhooks', ['webhooks:write'], {
        url,
        groups: ['sleep'],
      });
      assert.equal(thin.status, 201);
      assert.deepEqual(
        await code(await call('POST', '/v1/webhooks', sleepWriter, { url, groups: ['naps'] })),
        [400, 'bad_request'],
      );
      assert.deepEqual(
        await code(await call('POST', '/v1/webhooks', sleepWriter, { url, groups: [] })),
        [400, 'bad_request'],
      );
    } finally {
      t.close();
    }
  });

  it('shows a body and its excerpt only to scopes covering it, and retries it only with them', async () => {
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: () => new Response('{"echo":"night"}', { status: 500 }),
    });
    try {
      await t.push('sleep_sessions', [night('n1')]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      assert.deepEqual(d!.groups, ['scores', 'sleep', 'stress']);
      const call = routes(t);
      type Log = {
        data: { id: string; body: unknown; responseExcerpt: unknown; groups: string[] }[];
      };
      const log = async (scopes: Scope[]) =>
        (await (await call('GET', '/v1/webhooks/ep1/deliveries', scopes)).json()) as Log;

      const heart = await log(['data:read:heart', 'webhooks:read']);
      assert.equal(heart.data[0]!.body, null);
      assert.equal(heart.data[0]!.responseExcerpt, null);
      assert.deepEqual(heart.data[0]!.groups, ['scores', 'sleep', 'stress']);
      const sleepOnly = await log(['data:read:sleep', 'webhooks:read']);
      assert.equal(sleepOnly.data[0]!.body, null, 'the body carries stress and scores too');
      const covering = await log([
        'data:read:sleep',
        'data:read:stress',
        'data:read:scores',
        'webhooks:read',
      ]);
      assert.notEqual(covering.data[0]!.body, null);
      assert.equal(covering.data[0]!.responseExcerpt, '{"echo":"night"}');
      assert.notEqual((await log(['data:read', 'webhooks:read'])).data[0]!.body, null);

      const retryPath = `/v1/webhooks/ep1/deliveries/${d!.id}/retry`;
      assert.deepEqual(
        await code(await call('POST', retryPath, ['data:read:sleep', 'webhooks:write'])),
        [403, 'insufficient_scope'],
      );
      const retried = await call('POST', retryPath, [
        'data:read:sleep',
        'data:read:stress',
        'data:read:scores',
        'webhooks:write',
      ]);
      assert.equal(retried.status, 202);
    } finally {
      t.close();
    }
  });

  /** Every group scope, and no `data:read`. */
  const allGroupScopes = OPTIONAL_SHARING_GROUPS.map((g) => `data:read:${g}` as Scope);

  it('shows and retries a body that needs full access only with data:read, and sends it only while everything is shared', async () => {
    const t = await setup({
      endpoint: { includeRecords: true },
      respond: () => new Response('{"echo":"legacy"}', { status: 500 }),
    });
    try {
      await t.push('daily_metrics', [rec(7, { metricKey: 'legacy', value: 1 })]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      assert.equal(d!.groups, null);
      assert.equal(d!.status, 'pending');
      const call = routes(t);
      type Log = { data: { body: unknown; responseExcerpt: unknown; groups: unknown }[] };
      const log = async (scopes: Scope[]) =>
        (await (await call('GET', '/v1/webhooks/ep1/deliveries', scopes)).json()) as Log;

      const groupsOnly = await log([...allGroupScopes, 'webhooks:read']);
      assert.equal(groupsOnly.data[0]!.groups, null);
      assert.equal(groupsOnly.data[0]!.body, null);
      assert.equal(groupsOnly.data[0]!.responseExcerpt, null);
      const full = await log(['data:read', 'webhooks:read']);
      assert.notEqual(full.data[0]!.body, null);
      assert.equal(full.data[0]!.responseExcerpt, '{"echo":"legacy"}');

      const retryPath = `/v1/webhooks/ep1/deliveries/${d!.id}/retry`;
      assert.deepEqual(
        await code(await call('POST', retryPath, [...allGroupScopes, 'webhooks:write'])),
        [403, 'insufficient_scope'],
      );
      assert.equal((await call('POST', retryPath, ['data:read', 'webhooks:write'])).status, 202);

      // A custom manifest listing every group is not everything: the log
      // hides the body and the send refuses it.
      t.setManifest(custom(...SHARING_GROUPS));
      assert.equal((await log(['data:read', 'webhooks:read'])).data[0]!.body, null);
      t.setResponder(() => new Response('ok'));
      t.sent.length = 0;
      const [result] = await t.engine.deliverDue();
      assert.equal(result!.outcome, 'cancelled');
      assert.equal(t.sent.length, 0);
      assert.equal((await t.memory.store.getDelivery(d!.id))!.status, 'cancelled');
    } finally {
      t.close();
    }
  });

  it('purges a body that needs full access on a narrowing to any custom manifest', async () => {
    const t = await setup({ respond: () => new Response('ok') });
    try {
      await t.push('daily_metrics', [rec(7, { metricKey: 'legacy', value: 1 })]);
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const before = t.memory.deliveries();
      assert.deepEqual(
        before.map((d) => [d.groups, d.status]).sort((a) => (a[0] === null ? 1 : -1)),
        [
          [['activity'], 'succeeded'],
          [null, 'succeeded'],
        ],
      );
      await t.memory.store.purgeForSharing({
        revision: 1,
        manifest: custom(...SHARING_GROUPS),
        deliveries: [],
      });
      const after = t.memory.deliveries();
      assert.equal(after.find((d) => d.groups === null)!.body, null);
      // A thin body of groups still shared keeps its body.
      assert.notEqual(after.find((d) => d.groups !== null)!.body, null);
    } finally {
      t.close();
    }
  });

  it('needs scopes covering a thin delivery to retry it, deletions included; events without data need webhooks:write alone', async () => {
    const t = await setup({ respond: () => new Response('', { status: 500 }) });
    try {
      await t.push('daily_metrics', [metric('stress_level', '2026-12-01', 3)]);
      await t.remove('daily_metrics', ['stress_level:2026-12-01']);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      const event = JSON.parse(d!.body!) as SentEvent;
      assert.deepEqual(event.data.deleted, ['stress_level:2026-12-01']);
      assert.equal(d!.holdsRecords, false);
      assert.deepEqual(d!.groups, ['stress']);
      const call = routes(t);
      const retryPath = `/v1/webhooks/ep1/deliveries/${d!.id}/retry`;
      for (const scopes of [
        ['webhooks:write'],
        ['data:read:sleep', 'webhooks:write'],
      ] as Scope[][]) {
        assert.deepEqual(
          await code(await call('POST', retryPath, scopes)),
          [403, 'insufficient_scope'],
          scopes.join(','),
        );
      }
      assert.deepEqual(
        await code(
          await call('POST', '/v1/webhooks/ep1/deliveries/nope/retry', ['webhooks:write']),
        ),
        [404, 'not_found'],
      );
      assert.equal(
        (await call('POST', retryPath, ['data:read:stress', 'webhooks:write'])).status,
        202,
      );

      const tested = await call('POST', '/v1/webhooks/ep1/test', ['webhooks:write']);
      assert.equal(tested.status, 202);
      const testId = ((await tested.json()) as { data: { id: string } }).data.id;
      assert.equal(
        (await call('POST', `/v1/webhooks/ep1/deliveries/${testId}/retry`, ['webhooks:write']))
          .status,
        202,
      );
    } finally {
      t.close();
    }
  });

  it('answers 423 to a retry and shows no bodies while the fence is up', async () => {
    const t = await setup({ respond: () => new Response('echo', { status: 500 }) });
    try {
      await t.push('activities', [rec('a1', { startedAtUtc: T0 })]);
      await t.engine.tick();
      const [d] = t.memory.deliveries();
      const call = routes(t);
      const full: Scope[] = ['data:read', 'webhooks:read', 'webhooks:write'];
      t.setFence(true);
      const log = (await (await call('GET', '/v1/webhooks/ep1/deliveries', full)).json()) as {
        data: { body: unknown; responseExcerpt: unknown }[];
      };
      assert.equal(log.data[0]!.body, null);
      assert.equal(log.data[0]!.responseExcerpt, null);
      assert.deepEqual(
        await code(await call('POST', `/v1/webhooks/ep1/deliveries/${d!.id}/retry`, full)),
        [423, 'data_deleting'],
      );
      t.setFence(false);
      const retried = await call('POST', `/v1/webhooks/ep1/deliveries/${d!.id}/retry`, full);
      assert.equal(retried.status, 202);
    } finally {
      t.close();
    }
  });
});
