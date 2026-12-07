import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';

import { SCOPES, type Scope } from '@zykeco/data-api';
import { runDataApiConformance, type ConformanceHarness } from '@zykeco/data-api/conformance';
import { WIPE_CONFIRM_TOKEN } from '@zykeco/sync-protocol';

import { buildApp } from '../../src/app.js';
import { createDb } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { pruneTombstones } from '../../src/stores/change-feed.js';
import { makeEnv } from '../helpers.js';

const API_KEY = { name: 'conformance', secret: 'k'.repeat(40) };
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
 * real HTTP sync path with the write secret; the suite reads through the REST
 * routes with the credentials the server accepts. No webhooks (self-hosted
 * has none), so the suite skips those cases.
 */
async function createHarness(): Promise<ConformanceHarness> {
  const env = makeEnv({ mcpEnabled: false, apiKeys: [API_KEY] });
  const db = createDb(env.databaseUrl);
  await runMigrations(db);
  const app = buildApp(db, env);

  const write = async (path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: [
        ['authorization', `Bearer ${env.writeSecret}`],
        ['content-type', 'application/json'],
      ],
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, `${path}: ${await res.text()}`);
  };

  return {
    request: async (path, init) => app.request(path, init),
    token(scopes) {
      // An API key holds exactly data:read; the write secret holds every scope.
      if (sameScopes(scopes, ['data:read'])) return API_KEY.secret;
      if (sameScopes(scopes, SCOPES)) return env.writeSecret;
      return null;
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
});
