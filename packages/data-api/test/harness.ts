import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient, type Client } from '@libsql/client';
import {
  CHANGE_FEED_MIGRATION,
  CHANGE_FEED_PRUNE_TOMBSTONES,
  CHANGE_FEED_WIPE_BEGIN,
  CHANGE_FEED_WIPE_END,
} from '@zykeco/server-core';
import type { RecordId, RecordWrite } from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import {
  apiErrorResponse,
  createDataRoutes,
  DATA_API_INDEXES,
  type Principal,
  type Scope,
} from '../src/index.js';
import type { ConformanceHarness } from '../src/conformance/index.js';

/**
 * The `records` table as both servers create it (blob id: no affinity), with
 * the one sort index they share. Zyke Cloud's extra heart rate minute index is
 * {@link CLOUD_HR_MINUTE_INDEX}.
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
  "CREATE INDEX records_activity_started_idx ON records (collection, json_extract(payload, '$.startedAtUtc'))",
];

export const CLOUD_HR_MINUTE_INDEX =
  "CREATE INDEX records_hr_minute_idx ON records (collection, json_extract(payload, '$.minuteStartUtc'))";

const bindId = (id: RecordId) => (typeof id === 'number' ? BigInt(id) : id);

export interface TestStore {
  client: Client;
  close(): void;
}

/**
 * A temp-file store with the change feed and the read indexes installed (a
 * `file:` URL, as both servers use).
 */
export async function createTestStore(extraDdl: readonly string[] = []): Promise<TestStore> {
  const dir = mkdtempSync(join(tmpdir(), 'data-api-'));
  const client = createClient({ url: `file:${join(dir, 'store.db')}` });
  await client.batch(
    [...RECORDS_DDL, ...CHANGE_FEED_MIGRATION, ...DATA_API_INDEXES, ...extraDdl],
    'write',
  );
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
}

/** The data API mounted on a plain Hono app, with tokens minted per scope set. */
export async function createConformanceHarness(
  options: ServerOptions = {},
): Promise<ConformanceHarness> {
  const store = await createTestStore();
  const tokens = new Map<string, readonly Scope[]>();
  const app = new Hono();
  app.route(
    '/',
    createDataRoutes<Principal>({
      server: options.server ?? 'self-hosted',
      authorize(c, scope) {
        const header = c.req.header('authorization') ?? '';
        const scopes = tokens.get(header.replace(/^Bearer /, ''));
        if (!scopes)
          return apiErrorResponse(401, 'unauthorized', 'a valid bearer token is required');
        if (scope !== null && !scopes.includes(scope)) {
          return apiErrorResponse(403, 'insufficient_scope', `this endpoint needs ${scope}`);
        }
        return { scopes, keyId: 'test-key' };
      },
      openStore: () => store.client,
    }),
  );
  app.get('/v1/health', (c) => c.text('ok'));

  return {
    request: async (path, init) => app.request(path, init),
    token(scopes) {
      const token = `t${tokens.size}`;
      tokens.set(token, [...scopes]);
      return token;
    },
    push: (collection, rows) => pushRecords(store.client, collection, rows),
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
      await store.client.batch(
        [...CHANGE_FEED_WIPE_BEGIN, 'DELETE FROM records', ...CHANGE_FEED_WIPE_END],
        'write',
      );
    },
    async pruneTombstones(cutoffMs) {
      await store.client.batch(
        CHANGE_FEED_PRUNE_TOMBSTONES.map((sql) => ({ sql, args: [cutoffMs] })),
        'write',
      );
    },
    async close() {
      store.close();
    },
  };
}
