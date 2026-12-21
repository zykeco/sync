import { describe, it } from 'node:test';

import {
  accessOfManifest,
  allowsGroup,
  groupOfRecord,
  SHARE_EVERYTHING,
  type Collection,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import { Hono, type Context } from 'hono';

import type { ConformanceSentRequest } from '../src/conformance/index.js';
import {
  runSharingWebhookConformance,
  type SharingWebhookHarness,
} from '../src/conformance/sharing-webhooks.js';
import {
  apiErrorResponse,
  createMemoryWebhookStore,
  createWebhookEngine,
  createWebhookRoutes,
  hasScope,
  newWebhookEndpoint,
  type Principal,
  type Scope,
  type WebhookEventType,
} from '../src/index.js';
import { createTestStore, pushRecords } from './harness.js';

/**
 * A server with the reference webhook store whose sharing change runs the
 * real order: policy and fence, drain, store clean-up, webhook purge, fence
 * lifted. The store clean-up here deletes withheld rows only (enough for
 * webhook bodies, which project fields themselves).
 */
async function createSharingHarness(
  managedBy: 'api' | 'environment',
): Promise<SharingWebhookHarness> {
  const store = await createTestStore();
  const tokens = new Map<string, readonly Scope[]>();
  let clock = Date.UTC(2026, 11, 1);
  let status = 200;
  let manifest: SharingManifest = SHARE_EVERYTHING;
  let revision = 0;
  let fenced = false;
  const sent: ConformanceSentRequest[] = [];
  const memory = createMemoryWebhookStore();
  const engine = createWebhookEngine({
    store: memory.store,
    openRecords: () => store.client,
    now: () => clock,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: String(init.body),
      });
      return new Response('{"received":true}', { status });
    }) as typeof fetch,
    sharingOf: () => manifest,
    sharingFenced: () => fenced,
  });
  const authorize = (c: Context, scope: Scope | null) => {
    const scopes = tokens.get((c.req.header('authorization') ?? '').replace(/^Bearer /, ''));
    if (!scopes) return apiErrorResponse(401, 'unauthorized', 'a valid bearer token is required');
    if (scope !== null && !hasScope(scopes, scope)) {
      return apiErrorResponse(403, 'insufficient_scope', `this endpoint needs ${scope}`);
    }
    return { scopes } satisfies Principal;
  };
  const app = new Hono();
  app.route(
    '/',
    createWebhookRoutes<Principal>({
      authorize,
      open: () => ({
        store: memory.store,
        engine,
        ...(managedBy === 'api' ? { management: memory.management } : {}),
      }),
      now: () => clock,
    }),
  );

  return {
    request: async (path, init) => app.request(path, init),
    token(scopes) {
      const token = `t${tokens.size}`;
      tokens.set(token, [...scopes]);
      return token;
    },
    push: (collection, rows) => engine.exclusive(() => pushRecords(store.client, collection, rows)),
    async remove() {
      throw new Error('not used by the sharing cases');
    },
    async wipe() {
      throw new Error('not used by the sharing cases');
    },
    async pruneTombstones() {
      throw new Error('not used by the sharing cases');
    },
    async setSharing(next) {
      manifest = next;
      revision += 1;
      fenced = true;
      await engine.drainUser();
      const access = accessOfManifest(next);
      const rows = await store.client.execute('SELECT collection, id, payload FROM records');
      const withheld = rows.rows.filter(
        (r) =>
          !allowsGroup(
            access,
            groupOfRecord(String(r.collection), r.id as string, JSON.parse(String(r.payload))),
          ),
      );
      if (withheld.length > 0) {
        await store.client.batch(
          withheld.map((r) => ({
            sql: 'DELETE FROM records WHERE collection = ? AND id = ?',
            args: [r.collection ?? null, r.id ?? null],
          })),
          'write',
        );
      }
      await engine.purgeForSharing({ revision, manifest: next });
      fenced = false;
    },
    webhooks: {
      managedBy,
      async configure(config) {
        const id = `env${Math.random().toString(36).slice(2, 8)}`;
        memory.addEndpoint(
          newWebhookEndpoint({
            id,
            fields: {
              url: config.url,
              includeRecords: config.includeRecords ?? false,
              collections: (config.collections as Collection[] | undefined) ?? null,
              events: (config.events as WebhookEventType[] | undefined) ?? null,
            },
            secret: config.secret,
            now: clock,
          }),
          await engine.headCursor(),
        );
        return id;
      },
      sent: () => sent,
      respondWith(next) {
        status = next;
      },
      async tick() {
        await engine.tick();
      },
      advance(ms) {
        clock += ms;
      },
    },
    async close() {
      store.close();
    },
  };
}

describe('webhook sharing conformance, endpoints managed through the API', () => {
  runSharingWebhookConformance({ describe, it }, () => createSharingHarness('api'));
});

describe('webhook sharing conformance, endpoints configured in the environment', () => {
  runSharingWebhookConformance({ describe, it }, () => createSharingHarness('environment'));
});
