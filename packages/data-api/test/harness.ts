import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient, type Client } from '@libsql/client';
import {
  CHANGE_FEED_MIGRATION,
  CHANGE_FEED_PRUNE_TOMBSTONES,
  CHANGE_FEED_WIPE_BEGIN,
  CHANGE_FEED_WIPE_END,
  enforceSharing,
} from '@zykeco/server-core';
import {
  accessOfManifest,
  intersectAccess,
  SHARE_EVERYTHING,
  type RecordId,
  type RecordWrite,
  type SharingManifest,
} from '@zykeco/sync-protocol';
import { Hono, type Context } from 'hono';

import {
  accessOfScopes,
  apiErrorResponse,
  buildDataWipedDelivery,
  createDataRoutes,
  createMcpReader,
  hasScope,
  createMemoryWebhookStore,
  createWebhookEngine,
  createWebhookRoutes,
  DATA_API_INDEXES,
  newWebhookEndpoint,
  type McpReader,
  type Principal,
  type Scope,
  type WebhookEventType,
} from '../src/index.js';
import type {
  ConformanceHarness,
  ConformanceSentRequest,
  ConformanceWebhooks,
} from '../src/conformance/index.js';
import type { Collection } from '@zykeco/sync-protocol';

/**
 * The `records` table as both servers create it (blob id: no affinity), with
 * the sort indexes both ship (self-hosted migrations 0000 and 0002, Zyke
 * Cloud's schema DDL).
 */
const RECORDS_DDL = [
  `CREATE TABLE records (
  collection text NOT NULL,
  id blob NOT NULL,
  updated_at integer NOT NULL,
  payload_version integer DEFAULT 1 NOT NULL,
  payload text NOT NULL,
  attachment text,
  synced_at integer DEFAULT 0 NOT NULL,
  PRIMARY KEY (collection, id)
)`,
  "CREATE INDEX records_hr_minute_idx ON records (collection, json_extract(payload, '$.minuteStartUtc'))",
  "CREATE INDEX records_activity_started_idx ON records (collection, json_extract(payload, '$.startedAtUtc'))",
];

const bindId = (id: RecordId) => (typeof id === 'number' ? BigInt(id) : id);

export interface TestStore {
  client: Client;
  close(): void;
}

/**
 * A temp-file store with the change feed and the read indexes installed (a
 * `file:` URL, as both servers use).
 */
export async function createTestStore(): Promise<TestStore> {
  const dir = mkdtempSync(join(tmpdir(), 'data-api-'));
  const client = createClient({ url: `file:${join(dir, 'store.db')}` });
  await client.batch([...RECORDS_DDL, ...CHANGE_FEED_MIGRATION, ...DATA_API_INDEXES], 'write');
  return {
    client,
    close() {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function pushRecords(client: Client, collection: string, rows: RecordWrite[]) {
  await client.batch(
    rows.map((r) => ({
      sql:
        'INSERT INTO records (collection, id, updated_at, payload_version, payload, attachment, synced_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET ' +
        'updated_at = excluded.updated_at, payload_version = excluded.payload_version, ' +
        'payload = excluded.payload, attachment = excluded.attachment, synced_at = excluded.synced_at ' +
        'WHERE excluded.updated_at > records.updated_at',
      args: [
        collection,
        bindId(r.id),
        r.updatedAt,
        r.payloadVersion,
        JSON.stringify(r.payload),
        r.attachment === undefined || r.attachment === null ? null : JSON.stringify(r.attachment),
        Date.now(),
      ],
    })),
    'write',
  );
}

interface ServerOptions {
  server?: 'zyke-cloud' | 'self-hosted';
  /** Mounts the webhook routes: endpoints managed through the API or configured as from the environment. */
  webhooks?: 'api' | 'environment';
}

/** The MCP tools as both servers name them, mapped to the shared reader's methods. */
const MCP_TOOLS: Record<string, (reader: McpReader, args: never) => Promise<{ result: unknown }>> =
  {
    query_collection: (r, a) => r.queryCollection(a),
    list_user_timezones: (r, a) => r.listUserTimezones(a),
    get_user_profile: (r) => r.getUserProfile(),
    get_user_preferences: (r) => r.getUserPreferences(),
    list_daily_metrics: (r, a) => r.listDailyMetrics(a),
    list_weekly_metrics: (r, a) => r.listWeeklyMetrics(a),
    list_daily_stress_burden: (r, a) => r.listDailyStressBurden(a),
    list_heart_rate_minute: (r, a) => r.listHeartRateMinute(a),
    list_spo2_readings: (r, a) => r.listSpo2Readings(a),
    list_sleep_sessions: (r, a) => r.listSleepSessions(a),
    list_hr_zone_history: (r, a) => r.listHrZoneHistory(a),
    list_activities: (r, a) => r.listActivities(a),
    get_activity: (r, a) => r.getActivity(a),
    list_log_entries: (r, a) => r.listLogEntries(a),
    list_assessments: (r, a) => r.listAssessments(a),
  };

/** The data API mounted on a plain Hono app, with tokens minted per scope set. */
export async function createConformanceHarness(
  options: ServerOptions = {},
): Promise<ConformanceHarness> {
  const store = await createTestStore();
  const tokens = new Map<string, readonly Scope[]>();
  let manifest: SharingManifest = SHARE_EVERYTHING;
  let revision = 0;
  const app = new Hono();
  const authorize = (c: Context, scope: Scope | null) => {
    const header = c.req.header('authorization') ?? '';
    const scopes = tokens.get(header.replace(/^Bearer /, ''));
    if (!scopes) return apiErrorResponse(401, 'unauthorized', 'a valid bearer token is required');
    if (scope !== null && !hasScope(scopes, scope)) {
      return apiErrorResponse(403, 'insufficient_scope', `this endpoint needs ${scope}`);
    }
    return { scopes, keyId: 'test-key' } satisfies Principal;
  };
  app.route(
    '/',
    createDataRoutes<Principal>({
      server: options.server ?? 'self-hosted',
      authorize,
      openStore: () => store.client,
      sharingOf: () => manifest,
      openApiWebhooks: options.webhooks !== undefined,
    }),
  );
  app.get('/v1/health', (c) => c.text('ok'));

  // Webhooks: the reference store, a captured transport and a driven clock.
  let clock = Date.UTC(2026, 11, 1);
  let status = 200;
  const sent: ConformanceSentRequest[] = [];
  const memory = createMemoryWebhookStore();
  const engine = createWebhookEngine({
    store: memory.store,
    openRecords: () => store.client,
    sharingOf: () => manifest,
    now: () => clock,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: String(init.body),
      });
      return new Response('', { status });
    }) as typeof fetch,
  });
  let webhooks: ConformanceWebhooks | undefined;
  if (options.webhooks) {
    const managed = options.webhooks === 'api';
    app.route(
      '/',
      createWebhookRoutes<Principal>({
        authorize,
        open: () => ({
          store: memory.store,
          engine,
          ...(managed ? { management: memory.management } : {}),
        }),
        now: () => clock,
      }),
    );
    webhooks = {
      managedBy: options.webhooks,
      async configure(config) {
        const id = `env${memory.deliveries().length}${Math.random().toString(36).slice(2, 6)}`;
        const endpoint = newWebhookEndpoint({
          id,
          fields: {
            url: config.url,
            includeRecords: config.includeRecords ?? false,
            collections: (config.collections as Collection[] | undefined) ?? null,
            events: (config.events as WebhookEventType[] | undefined) ?? null,
          },
          secret: config.secret,
          now: clock,
        });
        memory.addEndpoint(endpoint, await engine.headCursor());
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
    };
  }

  return {
    request: async (path, init) => app.request(path, init),
    token(scopes) {
      const token = `t${tokens.size}`;
      tokens.set(token, [...scopes]);
      return token;
    },
    // Sync writes run in the owner's send gate, as the webhook contract requires.
    push: (collection, rows) => engine.exclusive(() => pushRecords(store.client, collection, rows)),
    // The policy change in the servers' order: policy, drain, store, webhook copies.
    async setSharing(next) {
      manifest = next;
      revision += 1;
      await engine.drainUser();
      await engine.exclusive(async () => {
        await enforceSharing(store.client, next);
      });
      await engine.purgeForSharing({ revision, manifest: next });
    },
    async mcp(scopes, tool, args) {
      const granted = accessOfScopes(scopes);
      if (!granted) throw new Error('no data scope');
      const run = MCP_TOOLS[tool];
      if (!run) throw new Error(`unknown tool: ${tool}`);
      const reader = createMcpReader(store.client, {
        access: intersectAccess(accessOfManifest(manifest), granted),
        manifest,
      });
      return (await run(reader, args as never)).result;
    },
    async remove(collection, ids) {
      await store.client.batch(
        ids.map((id) => ({
          sql: 'DELETE FROM records WHERE collection = ? AND id = ?',
          args: [collection, bindId(id)],
        })),
        'write',
      );
    },
    async wipe() {
      // The store wipe and the webhook purge, in the gate (self-hosted: one batch).
      await engine.exclusive(async () => {
        await store.client.batch(
          [...CHANGE_FEED_WIPE_BEGIN, 'DELETE FROM records', ...CHANGE_FEED_WIPE_END],
          'write',
        );
        const wipeId = `w${clock}`;
        const wiped = (await memory.store.listEndpoints())
          .map((endpoint) => buildDataWipedDelivery({ endpoint, wipeId, now: clock }))
          .filter((d) => d !== null);
        await memory.store.purgeForWipe({ wipeId, deliveries: wiped });
      });
    },
    async pruneTombstones(cutoffMs) {
      await store.client.batch(
        CHANGE_FEED_PRUNE_TOMBSTONES.map((sql) => ({ sql, args: [cutoffMs] })),
        'write',
      );
    },
    ...(webhooks ? { webhooks } : {}),
    async close() {
      store.close();
    },
  };
}
