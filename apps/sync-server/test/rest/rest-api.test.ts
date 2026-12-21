import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { DATA_API_INDEXES, type Scope } from '@zykeco/data-api';
import { Hono } from 'hono';

import { createRestAuthorize } from '../../src/rest/authorize.js';
import { obtainToken, startTestApp, type TestContext } from '../helpers.js';

const FULL: Scope[] = ['data:read'];
const KEY = { name: 'grafana', secret: 'a'.repeat(32), scopes: FULL };
const OTHER_KEY = { name: 'backup-check', secret: 'b'.repeat(40), scopes: FULL };

const get = (ctx: TestContext, path: string, token?: string) =>
  fetch(`${ctx.url}${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});

async function body(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

/** A `/v1/whoami` answer without its `sharing` summary (checked by the sharing tests). */
async function who(res: Response): Promise<Record<string, unknown>> {
  const { sharing, ...rest } = await body(res);
  assert.equal((sharing as { mode?: unknown } | undefined)?.mode, 'all');
  return rest;
}

describe('REST data API: credentials', () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startTestApp({ apiKeys: [KEY, OTHER_KEY] });
  });
  after(async () => {
    await ctx.close();
  });

  it('gives the write secret only data:read (no webhooks here) and no key id', async () => {
    const res = await get(ctx, '/v1/whoami', ctx.env.writeSecret);
    assert.equal(res.status, 200);
    assert.deepEqual(await who(res), { server: 'self-hosted', scopes: ['data:read'] });
  });

  it('gives the read secret data:read', async () => {
    const res = await get(ctx, '/v1/whoami', ctx.env.readSecret);
    assert.equal(res.status, 200);
    assert.deepEqual(await who(res), { server: 'self-hosted', scopes: ['data:read'] });
  });

  it('gives each API key data:read and its name as the key id', async () => {
    for (const key of [KEY, OTHER_KEY]) {
      const res = await get(ctx, '/v1/whoami', key.secret);
      assert.equal(res.status, 200);
      assert.deepEqual(await who(res), {
        server: 'self-hosted',
        scopes: ['data:read'],
        keyId: key.name,
      });
    }
  });

  it('reads data with an API key', async () => {
    const res = await get(ctx, '/v1/data/daily-metrics', KEY.secret);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await body(res), { data: [], nextCursor: null });
  });

  it('answers 401 with a challenge for a missing, unknown or near-miss token', async () => {
    for (const token of [undefined, 'nope', KEY.secret.slice(0, -1), `${KEY.secret}a`, KEY.name]) {
      const res = await get(ctx, '/v1/data/daily-metrics', token);
      assert.equal(res.status, 401, `token ${String(token)}`);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer realm="zyke"');
      const b = await body(res);
      assert.equal(b.code, 'unauthorized');
      assert.ok(!JSON.stringify(b).includes(KEY.secret.slice(0, 8)));
    }
  });

  it('refuses a token without the bearer scheme', async () => {
    const res = await fetch(`${ctx.url}/v1/whoami`, {
      headers: { authorization: `Basic ${KEY.secret}` },
    });
    assert.equal(res.status, 401);
  });

  it('accepts the scheme in any case', async () => {
    const res = await fetch(`${ctx.url}/v1/whoami`, {
      headers: { authorization: `bearer ${KEY.secret}` },
    });
    assert.equal(res.status, 200);
  });

  it('never lets an API key write, delete or wipe', async () => {
    const post = (path: string, payload: unknown) =>
      fetch(`${ctx.url}${path}`, {
        method: 'POST',
        headers: [
          ['authorization', `Bearer ${KEY.secret}`],
          ['content-type', 'application/json'],
        ],
        body: JSON.stringify(payload),
      });
    const batch = await post('/v1/sync/daily_metrics/batch', {
      rows: [{ id: 'x', updatedAt: 1, payloadVersion: 1, payload: {} }],
    });
    assert.equal(batch.status, 401);
    assert.equal((await post('/v1/sync/daily_metrics/delete', { ids: ['x'] })).status, 401);
    assert.equal((await post('/v1/sync/wipe', { confirm: 'wipe-all-data' })).status, 401);
  });

  it('keeps a REST key and the write credential apart, also when combined in one header', async () => {
    const sync = (authorization: string) =>
      fetch(`${ctx.url}/v1/sync/daily_metrics/batch`, {
        method: 'POST',
        headers: [
          ['authorization', authorization],
          ['content-type', 'application/json'],
        ],
        body: JSON.stringify({ rows: [] }),
      });
    const rest = (authorization: string) =>
      fetch(`${ctx.url}/v1/whoami`, { headers: { authorization } });
    const W = ctx.env.writeSecret;
    const K = KEY.secret;

    // The key alone never writes; the write secret alone writes.
    assert.equal((await sync(`Bearer ${K}`)).status, 401);
    assert.equal((await sync(`Bearer ${W}`)).status, 200);
    // A header carrying both, in either order, is neither credential on either surface.
    for (const header of [`Bearer ${K} ${W}`, `Bearer ${W} ${K}`]) {
      assert.equal((await sync(header)).status, 401, header);
      assert.equal((await rest(header)).status, 401, header);
    }
    // On REST the write secret is not an API key: it holds data:read and no key id.
    assert.deepEqual(await who(await rest(`Bearer ${W}`)), {
      server: 'self-hosted',
      scopes: ['data:read'],
    });
  });

  it('never accepts an API key as the MCP client secret', async () => {
    const { status } = await obtainToken(ctx.url, ctx.env.mcp!.clientId, KEY.secret);
    assert.equal(status, 401);
  });

  it('serves the OpenAPI document without a credential and without webhooks', async () => {
    const res = await get(ctx, '/v1/openapi.json');
    assert.equal(res.status, 200);
    const doc = (await res.json()) as {
      servers: { url: string; description: string }[];
      paths: Record<string, unknown>;
      webhooks?: unknown;
    };
    assert.deepEqual(doc.servers, [{ url: ctx.url, description: 'self-hosted' }]);
    assert.ok(doc.paths['/v1/data/changes']);
    assert.equal(doc.webhooks, undefined);
    assert.ok(!Object.keys(doc.paths).some((p) => p.startsWith('/v1/webhooks')));
  });

  it('mounts no webhook routes', async () => {
    const res = await get(ctx, '/v1/webhooks', ctx.env.writeSecret);
    assert.equal(res.status, 404);
  });
});

describe('REST data API: insufficient scope', () => {
  it('answers 403 for a webhook scope, which no credential holds', async () => {
    const app = new Hono();
    const authorize = createRestAuthorize({
      readSecret: 'r'.repeat(32),
      writeSecret: 'w'.repeat(32),
      apiKeys: [KEY],
    });
    app.get('/probe', async (c) => {
      const result = await authorize(c, 'webhooks:write');
      return result instanceof Response ? result : c.json(result);
    });
    // No self-hosted credential holds a webhook scope, the write secret included.
    for (const secret of [KEY.secret, 'r'.repeat(32), 'w'.repeat(32)]) {
      const refused = await app.request('/probe', {
        headers: { authorization: `Bearer ${secret}` },
      });
      assert.equal(refused.status, 403);
      assert.equal((await body(refused)).code, 'insufficient_scope');
    }
  });
});

describe('REST data API: public URL', () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startTestApp({ publicUrl: 'https://sync.example.com' });
  });
  after(async () => {
    await ctx.close();
  });

  it('names PUBLIC_URL as the server of the OpenAPI document', async () => {
    const doc = (await (await get(ctx, '/v1/openapi.json')).json()) as {
      servers: { url: string }[];
    };
    assert.equal(doc.servers[0]!.url, 'https://sync.example.com');
  });
});

describe('REST data API: REST_API_ENABLED=false', () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startTestApp({ restApiEnabled: false });
  });
  after(async () => {
    await ctx.close();
  });

  it('answers 404 on every REST path', async () => {
    for (const path of ['/v1/whoami', '/v1/openapi.json', '/v1/data/daily-metrics']) {
      const res = await get(ctx, path, ctx.env.writeSecret);
      assert.equal(res.status, 404, path);
    }
  });

  it('keeps the sync routes and health', async () => {
    assert.equal((await get(ctx, '/v1/health')).status, 200);
    const res = await fetch(`${ctx.url}/v1/sync/daily_metrics/batch`, {
      method: 'POST',
      headers: [
        ['authorization', `Bearer ${ctx.env.writeSecret}`],
        ['content-type', 'application/json'],
      ],
      body: JSON.stringify({ rows: [{ id: 'x', updatedAt: 1, payloadVersion: 1, payload: {} }] }),
    });
    assert.equal(res.status, 200);
  });
});

describe('REST data API: store', () => {
  let ctx: TestContext;

  before(async () => {
    ctx = await startTestApp();
  });
  after(async () => {
    await ctx.close();
  });

  it('has every read index of the typed lists after migrating', async () => {
    const result = await ctx.db.$client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'index'",
    );
    const names = new Set(result.rows.map((r) => String(r.name)));
    assert.ok(DATA_API_INDEXES.length > 0);
    for (const ddl of DATA_API_INDEXES) {
      const name = /CREATE INDEX IF NOT EXISTS (\S+)/.exec(ddl)?.[1];
      assert.ok(name && names.has(name), `missing ${name}`);
    }
  });
});
