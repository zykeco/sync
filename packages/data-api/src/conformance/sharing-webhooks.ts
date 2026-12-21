import assert from 'node:assert/strict';

import {
  OPTIONAL_SHARING_GROUPS,
  type RecordWrite,
  type SharingManifest,
} from '@zykeco/sync-protocol';

import type { Scope } from '../scopes.js';
import type { ConformanceHarness, ConformanceTestApi } from './index.js';

/**
 * Conformance cases for webhooks under data sharing (the sharing plan,
 * sections 4.3 and 6.1). Register them next to `runDataApiConformance`.
 *
 * Harness needs, besides {@link ConformanceHarness}:
 *
 * - `webhooks`: present (the cases are skipped without it). Endpoints are
 *   created through `/v1/webhooks` when `managedBy` is `api`; for
 *   `environment` the cases that create endpoints with `groups` or a scoped
 *   key are skipped, the others configure the endpoint through `configure`.
 * - `token(scopes)`: issues group scopes (`data:read:sleep`) too; a harness
 *   that answers null for them skips those checks.
 * - `setSharing(manifest)`: changes the user's sharing policy through the
 *   server's real path and answers once it is fully applied: policy and fence
 *   committed, dispatch and sends drained, the store cleaned
 *   (`enforceSharing`) and the webhook purge committed (fence lifted). The
 *   policy revision goes up by one per call.
 * - The engine's `sharingOf` reads that policy, so bodies are built for it.
 */
export interface SharingWebhookHarness extends ConformanceHarness {
  setSharing: (manifest: SharingManifest) => Promise<void>;
}

export type MakeSharingWebhookHarness = () => Promise<SharingWebhookHarness>;

const T0 = Date.UTC(2026, 11, 1, 0, 0, 0);
const DAY = 24 * 3_600_000;

const FULL: Scope[] = ['data:read', 'webhooks:read', 'webhooks:write'];

/** Every group scope, and no `data:read`. */
const ALL_GROUP_SCOPES: Scope[] = OPTIONAL_SHARING_GROUPS.map((g) => `data:read:${g}` as Scope);

const custom = (...groups: string[]): SharingManifest =>
  ({ v: 1, mode: 'custom', groups }) as SharingManifest;

const rec = (id: string, payload: Record<string, unknown>): RecordWrite =>
  ({ id, updatedAt: T0, payloadVersion: 7, payload }) as RecordWrite;

const metric = (metricKey: string, isoDate: string, value: number) =>
  rec(`${metricKey}:${isoDate}`, { isoDate, metricKey, value });

/** A night that carries the day's stress values and its Sleep Score. */
const night = (id: string) =>
  rec(id, {
    startUtc: T0,
    durationMin: 455,
    sleepMeanStress: 37,
    sleepStressBurden: 0.25,
    sleepScore: 83,
  });

interface SentEvent {
  type: string;
  data: {
    collection?: string;
    reason?: string;
    records?: { id: unknown; payload: Record<string, unknown> }[];
  };
}

interface LoggedDelivery {
  id: string;
  eventType: string;
  status: string;
  holdsRecords: boolean;
  groups: string[] | null;
  body: unknown;
  responseExcerpt: unknown;
}

/** Registers the cases. Each builds its own harness and closes it. */
export function runSharingWebhookConformance(
  test: ConformanceTestApi,
  make: MakeSharingWebhookHarness,
): void {
  const { describe, it } = test;

  const withHarness = (fn: (h: SharingWebhookHarness) => Promise<void>) => async () => {
    const h = await make();
    try {
      if (!h.webhooks) return;
      await fn(h);
    } finally {
      await h.close();
    }
  };

  const call = async (
    h: SharingWebhookHarness,
    method: string,
    path: string,
    scopes: readonly Scope[],
    body?: unknown,
  ) => {
    const token = await h.token(scopes);
    return h.request(path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };

  const expectError = async (res: Response, status: number, code: string) => {
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(res.status, status, JSON.stringify(body));
    assert.equal(body.code, code);
  };

  /** An endpoint, through the API or the environment; `null` when it cannot be made here. */
  async function endpoint(
    h: SharingWebhookHarness,
    config: {
      url: string;
      includeRecords?: boolean;
      collections?: string[];
      groups?: string[];
    },
    scopes: readonly Scope[] = FULL,
  ): Promise<string | null> {
    const w = h.webhooks!;
    if (w.managedBy === 'environment') {
      if (config.groups !== undefined) return null;
      return w.configure!({ ...config, secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw' });
    }
    const res = await call(h, 'POST', '/v1/webhooks', scopes, config);
    const body = (await res.json()) as { data: { id: string } };
    assert.equal(res.status, 201, JSON.stringify(body));
    return body.data.id;
  }

  const events = (h: SharingWebhookHarness) =>
    h.webhooks!.sent().map((r) => ({ ...r, event: JSON.parse(r.body) as SentEvent }));

  const log = async (h: SharingWebhookHarness, id: string, scopes: readonly Scope[]) => {
    const res = await call(h, 'GET', `/v1/webhooks/${id}/deliveries`, scopes);
    const body = (await res.json()) as { data: LoggedDelivery[] };
    assert.equal(res.status, 200, JSON.stringify(body));
    return body.data;
  };

  describe('data API conformance: webhooks and sharing', () => {
    it(
      'needs data scopes covering every group of a record-bearing endpoint, embedded ones included',
      withHarness(async (h) => {
        if (h.webhooks!.managedBy !== 'api') return;
        const sleepWriter: Scope[] = ['data:read:sleep', 'webhooks:write'];
        if (!(await h.token(sleepWriter))) return;
        // sleep_sessions embed stress and scores: `groups: null` covers them too.
        await expectError(
          await call(h, 'POST', '/v1/webhooks', sleepWriter, {
            url: 'https://a.example/hook',
            collections: ['sleep_sessions'],
            includeRecords: true,
          }),
          403,
          'insufficient_scope',
        );
        const id = await endpoint(
          h,
          {
            url: 'https://a.example/hook',
            collections: ['sleep_sessions'],
            groups: ['sleep'],
            includeRecords: true,
          },
          sleepWriter,
        );
        await expectError(
          await call(h, 'PATCH', `/v1/webhooks/${id}`, sleepWriter, {
            groups: ['sleep', 'stress'],
          }),
          403,
          'insufficient_scope',
        );
        await expectError(
          await call(h, 'PATCH', `/v1/webhooks/${id}`, sleepWriter, { groups: null }),
          403,
          'insufficient_scope',
        );
        const shown = (await (await call(h, 'GET', `/v1/webhooks/${id}`, FULL)).json()) as {
          data: { groups: unknown };
        };
        assert.deepEqual(shown.data.groups, ['sleep']);
      }),
    );

    it(
      'never sends stress values to an endpoint narrowed to sleep, while both are shared',
      withHarness(async (h) => {
        const w = h.webhooks!;
        const id = await endpoint(h, {
          url: 'https://sleep.example/hook',
          collections: ['sleep_sessions'],
          groups: ['sleep'],
          includeRecords: true,
        });
        if (id === null) return;
        await h.push('sleep_sessions', [night('n1')]);
        await w.tick();
        const [sent, ...rest] = events(h);
        assert.equal(rest.length, 0);
        const payload = sent!.event.data.records![0]!.payload;
        assert.equal(payload.durationMin, 455);
        assert.equal(payload.sleepMeanStress, null);
        assert.equal(payload.sleepStressBurden, null);
        assert.equal(payload.sleepScore, null);
        const [logged] = await log(h, id, FULL);
        assert.deepEqual(logged!.groups, ['sleep']);
      }),
    );

    it(
      'shows a logged body only to scopes covering its groups',
      withHarness(async (h) => {
        const w = h.webhooks!;
        const id = (await endpoint(h, {
          url: 'https://a.example/hook',
          collections: ['sleep_sessions'],
          includeRecords: true,
        }))!;
        await h.push('sleep_sessions', [night('n1')]);
        await w.tick();
        const [full] = await log(h, id, FULL);
        assert.notEqual(full!.body, null);
        assert.deepEqual(full!.groups, ['scores', 'sleep', 'stress']);
        const heartReader: Scope[] = ['data:read:heart', 'webhooks:read'];
        if (await h.token(heartReader)) {
          const [hidden] = await log(h, id, heartReader);
          assert.equal(hidden!.body, null);
          assert.equal(hidden!.responseExcerpt, null);
        }
        const heartWriter: Scope[] = ['data:read:heart', 'webhooks:write'];
        if (await h.token(heartWriter)) {
          await expectError(
            await call(h, 'POST', `/v1/webhooks/${id}/deliveries/${full!.id}/retry`, heartWriter),
            403,
            'insufficient_scope',
          );
        }
      }),
    );

    it(
      'keeps a body that needs full access from group scopes, even all of them, and from any custom manifest',
      withHarness(async (h) => {
        const w = h.webhooks!;
        const id = (await endpoint(h, {
          url: 'https://a.example/hook',
          collections: ['daily_metrics'],
          includeRecords: true,
        }))!;
        w.respondWith(500);
        // A metric key of no group: only full access reads it.
        await h.push('daily_metrics', [metric('no_such_metric', '2026-12-01', 1)]);
        await w.tick();
        const [logged] = await log(h, id, FULL);
        assert.equal(logged!.groups, null);
        assert.notEqual(logged!.body, null);
        const retryPath = `/v1/webhooks/${id}/deliveries/${logged!.id}/retry`;

        const groupReader: Scope[] = [...ALL_GROUP_SCOPES, 'webhooks:read'];
        if (await h.token(groupReader)) {
          const [hidden] = await log(h, id, groupReader);
          assert.equal(hidden!.groups, null);
          assert.equal(hidden!.body, null);
          assert.equal(hidden!.responseExcerpt, null);
        }
        const groupWriter: Scope[] = [...ALL_GROUP_SCOPES, 'webhooks:write'];
        if (await h.token(groupWriter)) {
          await expectError(
            await call(h, 'POST', retryPath, groupWriter),
            403,
            'insufficient_scope',
          );
        }

        // Every group known today, shared one by one, is not everything.
        await h.setSharing(custom(...OPTIONAL_SHARING_GROUPS));
        const purged = (await log(h, id, FULL)).find((d) => d.id === logged!.id);
        assert.equal(purged!.body, null);
        assert.equal(purged!.responseExcerpt, null);
        await expectError(await call(h, 'POST', retryPath, FULL), 410, 'delivery_expired');
        w.respondWith(200);
        w.advance(DAY);
        await w.tick();
        await w.tick();
        // Only the attempt before the narrowing ever carried it.
        const carried = events(h).filter((r) => r.body.includes('no_such_metric'));
        assert.equal(carried.length, 1);
      }),
    );

    it(
      'purges the webhook copies of a narrowing and asks every endpoint once for a resync',
      withHarness(async (h) => {
        const w = h.webhooks!;
        const id = (await endpoint(h, { url: 'https://a.example/hook', includeRecords: true }))!;
        // One delivered, one failing (pending its retry), both holding stress data.
        await h.push('daily_metrics', [metric('stress_mean', '2026-12-01', 33)]);
        await w.tick();
        w.respondWith(500);
        await h.push('daily_metrics', [metric('stress_mean', '2026-12-02', 35)]);
        await w.tick();
        const before = await log(h, id, FULL);
        assert.equal(before.length, 2);
        assert.ok(before.every((d) => d.body !== null));

        await h.setSharing(custom('heart', 'sleep', 'activity'));
        const after = await log(h, id, FULL);
        for (const d of after.filter((d) => d.eventType === 'records.changed')) {
          assert.equal(d.body, null, `${d.id} keeps no body`);
          assert.equal(d.responseExcerpt, null, `${d.id} keeps no excerpt`);
          await expectError(
            await call(h, 'POST', `/v1/webhooks/${id}/deliveries/${d.id}/retry`, FULL),
            410,
            'delivery_expired',
          );
        }

        w.respondWith(200);
        const sentBefore = w.sent().length;
        w.advance(DAY);
        await w.tick();
        await w.tick();
        const later = events(h).slice(sentBefore);
        const resyncs = later.filter((r) => r.event.type === 'data.resync_required');
        assert.equal(resyncs.length, 1);
        assert.equal(resyncs[0]!.event.data.reason, 'sharing_changed');
        assert.ok(!later.some((r) => r.body.includes('stress_mean')));

        // A second change asks again, once.
        await h.setSharing(custom('heart'));
        const sentThen = w.sent().length;
        await w.tick();
        await w.tick();
        const again = events(h)
          .slice(sentThen)
          .filter((r) => r.event.type === 'data.resync_required');
        assert.equal(again.length, 1);
      }),
    );
  });
}
