import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';

import { isDataScope, scopeOfGroup, type Scope } from '@zykeco/data-api';
import {
  runDataApiConformance,
  runSharingWebhookConformance,
  type SharingWebhookHarness,
} from '@zykeco/data-api/conformance';
import { OPTIONAL_SHARING_GROUPS, WIPE_CONFIRM_TOKEN } from '@zykeco/sync-protocol';

import { buildApp } from '../../src/app.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import type { ApiKey } from '../../src/env.js';
import { issueToken } from '../../src/mcp/oauth.js';
import { createChangeLimiter } from '../../src/routes/sharing.js';
import { pruneTombstones } from '../../src/stores/change-feed.js';
import { makeEnv } from '../helpers.js';

/**
 * One API key per scope set the suite asks for: `data:read`, and one key per
 * group (as `API_KEYS` entries `name:secret` and `name:secret:<group>`).
 */
const API_KEYS: ApiKey[] = [
  { name: 'conformance', secret: 'k'.repeat(40), scopes: ['data:read'] },
  ...OPTIONAL_SHARING_GROUPS.map((group, i) => ({
    name: `conformance-${group}`,
    secret: `g${i}`.padEnd(40, 'x'),
    scopes: [scopeOfGroup(group)],
  })),
];
/** The sync routes' `maxItems` for rows and ids. */
const BATCH = 500;

const sameScopes = (a: readonly Scope[], b: readonly Scope[]) =>
  a.length === b.length && b.every((s) => a.includes(s));

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(items.slice(i, i + BATCH));
  return out;
}

/**
 * A fresh self-hosted server per case: its own temp database, migrated as on
 * start, with the app built from the real env shape. Every write takes the
 * real HTTP sync path with the write secret, a sharing change the real
 * `PUT /v1/sync/sharing`; the suite reads through the REST routes with the
 * `API_KEYS` credentials the server accepts, and calls MCP tools over
 * `POST /mcp` with a token signed for the scopes, as the consent page issues
 * one. No webhooks (self-hosted has none), so the suite skips those cases.
 */
async function createHarness(): Promise<SharingWebhookHarness> {
  const env = makeEnv({ apiKeys: API_KEYS });
  const db = createDb(env.databaseUrl);
  await runMigrations(db);
  // The suite changes the policy more often than the hourly budget allows.
  const app = buildApp(db, env, { sharingLimiter: createChangeLimiter(Infinity) });

  const send = (method: string, path: string, body: unknown, token = env.writeSecret) =>
    app.request(path, {
      method,
      headers: [
        ['authorization', `Bearer ${token}`],
        ['content-type', 'application/json'],
      ],
      body: JSON.stringify(body),
    });

  const write = async (path: string, body: unknown) => {
    const res = await send('POST', path, body);
    assert.equal(res.status, 200, `${path}: ${await res.text()}`);
  };

  return {
    request: async (path, init) => app.request(path, init),
    token(scopes) {
      // Only data scopes exist here (no webhooks), one key per scope set above.
      if (!scopes.every(isDataScope)) return null;
      return API_KEYS.find((k) => sameScopes(scopes, k.scopes))?.secret ?? null;
    },
    async setSharing(manifest) {
      const current = await app.request('/v1/sync/sharing', {
        headers: { authorization: `Bearer ${env.writeSecret}` },
      });
      assert.equal(current.status, 200);
      const { revision } = (await current.json()) as { revision: number };
      const res = await send('PUT', '/v1/sync/sharing', { manifest, baseRevision: revision });
      assert.equal(res.status, 200, `PUT /v1/sync/sharing: ${await res.text()}`);
    },
    async mcp(scopes, tool, args) {
      const token = issueToken(env.mcp!, Date.now(), scopes).accessToken;
      const res = await send(
        'POST',
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } },
        token,
      );
      assert.equal(res.status, 200);
      const reply = (await res.json()) as {
        result?: { isError?: boolean; content?: { text: string }[] };
        error?: { message: string };
      };
      if (reply.error) throw new Error(reply.error.message);
      const text = reply.result?.content?.[0]?.text ?? '';
      if (reply.result?.isError) throw new Error(text);
      return JSON.parse(text) as unknown;
    },
    async push(collection, records) {
      for (const rows of chunks(records)) await write(`/v1/sync/${collection}/batch`, { rows });
    },
    async remove(collection, ids) {
      for (const part of chunks(ids)) await write(`/v1/sync/${collection}/delete`, { ids: part });
    },
    async wipe() {
      await write('/v1/sync/wipe', { confirm: WIPE_CONFIRM_TOKEN });
    },
    pruneTombstones: (cutoffMs) => pruneTombstones(db, cutoffMs),
    async close() {
      db.$client.close();
      rmSync(dirname(env.databaseUrl.slice('file:'.length)), { recursive: true, force: true });
    },
  };
}

describe('self-hosted sync server', () => {
  runDataApiConformance({ describe, it }, createHarness);
  // Registered for completeness: every case needs webhooks and is skipped here.
  runSharingWebhookConformance({ describe, it }, createHarness);
});
