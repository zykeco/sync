import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';

import { MCP_TOOL_GROUPS } from '@zykeco/data-api';
import type { RecordWrite, SharingManifest } from '@zykeco/sync-protocol';

import { parseApiKeys } from '../../src/env.js';
import {
  issueRefreshToken,
  issueToken,
  verifyRefreshToken,
  verifyToken,
} from '../../src/mcp/oauth.js';
import { callMcp, makeEnv, startTestApp, type TestContext } from '../helpers.js';

const T0 = Date.UTC(2026, 11, 1);
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const ALL: SharingManifest = { v: 1, mode: 'all' };
const custom = (...groups: string[]): SharingManifest =>
  ({ v: 1, mode: 'custom', groups }) as SharingManifest;

const rec = (id: string, payload: Record<string, unknown>): RecordWrite =>
  ({ id, updatedAt: T0, payloadVersion: 1, payload }) as RecordWrite;

const b64url = (buf: Buffer) => buf.toString('base64url');

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

function writeTo(ctx: TestContext, method: string, path: string, body: unknown) {
  return fetch(`${ctx.url}${path}`, {
    method,
    headers: [
      ['authorization', `Bearer ${ctx.env.writeSecret}`],
      ['content-type', 'application/json'],
    ],
    body: JSON.stringify(body),
  });
}

async function setSharing(ctx: TestContext, manifest: SharingManifest) {
  const current = await json(
    await fetch(`${ctx.url}/v1/sync/sharing`, {
      headers: { authorization: `Bearer ${ctx.env.writeSecret}` },
    }),
  );
  const res = await writeTo(ctx, 'PUT', '/v1/sync/sharing', {
    manifest,
    baseRevision: current.revision,
  });
  assert.equal(res.status, 200);
}

async function seed(ctx: TestContext) {
  const pushes: [string, RecordWrite[]][] = [
    [
      'sleep_sessions',
      [
        rec('n1', {
          isoDate: '2026-12-01',
          sleepOnsetS: T0 / 1000,
          wakeTimeS: T0 / 1000 + 8 * 3600,
          sleepMeanStress: 37,
        }),
      ],
    ],
    ['daily_stress_burden', [rec('d1', { isoDate: '2026-12-01', burden: 0.3 })]],
  ];
  for (const [collection, rows] of pushes) {
    assert.equal(
      (await writeTo(ctx, 'POST', `/v1/sync/${collection}/batch`, { rows })).status,
      200,
    );
  }
}

describe('scoped API keys', () => {
  const [coach, full] = parseApiKeys(
    `coach:${'c'.repeat(40)}:sleep|activity,grafana:${'g'.repeat(40)}`,
  );
  let ctx: TestContext;
  before(async () => {
    ctx = await startTestApp({ apiKeys: [coach!, full!] });
    await seed(ctx);
  });
  after(async () => {
    await ctx.close();
  });

  const get = (path: string, secret: string) =>
    fetch(`${ctx.url}${path}`, { headers: { authorization: `Bearer ${secret}` } });

  it('reads only the groups of the entry, and basics', async () => {
    const who = await json(await get('/v1/whoami', coach!.secret));
    assert.deepEqual(who.scopes, ['data:read:sleep', 'data:read:activity']);
    assert.equal(who.keyId, 'coach');
    const groups = (who.sharing as { groups: { id: string; accessible: boolean }[] }).groups;
    assert.deepEqual(
      groups.filter((g) => g.accessible).map((g) => g.id),
      ['basics', 'sleep', 'activity'],
    );

    const stress = await get('/v1/data/stress-burden', coach!.secret);
    assert.equal(stress.status, 403);
    assert.equal((await json(stress)).code, 'insufficient_scope');

    const sleep = await get('/v1/data/sleep-sessions', coach!.secret);
    assert.equal(sleep.status, 200);
    const nights = (await json(sleep)).data as Record<string, unknown>[];
    assert.equal(nights.length, 1);
    assert.equal(nights[0]!.sleepMeanStress, null);
  });

  it('reads everything with an entry without groups', async () => {
    const stress = await get('/v1/data/stress-burden', full!.secret);
    assert.equal(stress.status, 200);
    assert.equal(((await json(stress)).data as unknown[]).length, 1);
  });
});

describe('scoped MCP tokens', () => {
  it('carries the scopes in the signed access token; a token without them reads everything', () => {
    const env = makeEnv().mcp!;
    const scoped = issueToken(env, Date.now(), ['data:read:stress', 'data:read:sleep']);
    assert.equal(scoped.scope, 'data:read:sleep data:read:stress');
    const v = verifyToken(scoped.accessToken, env);
    assert.ok(v.ok);
    assert.deepEqual(v.scopes, ['data:read:sleep', 'data:read:stress']);

    const legacy = issueToken(env);
    assert.equal(legacy.scope, 'data:read');
    const lv = verifyToken(legacy.accessToken, env);
    assert.ok(lv.ok);
    assert.equal(lv.scopes, null);
    // The legacy layout: a 24-byte payload.
    assert.equal(Buffer.from(legacy.accessToken.split('.')[0]!, 'base64url').length, 24);
  });

  it('refuses a scope claim that was changed or that names no data scope', () => {
    const env = makeEnv().mcp!;
    const scoped = issueToken(env, Date.now(), ['data:read:sleep']).accessToken;
    const [payloadB64, sig] = scoped.split('.') as [string, string];
    const widened = Buffer.concat([
      Buffer.from(payloadB64, 'base64url').subarray(0, 24),
      Buffer.from('data:read'),
    ]);
    assert.deepEqual(verifyToken(`${b64url(widened)}.${sig}`, env), {
      ok: false,
      reason: 'bad_signature',
    });

    const junk = Buffer.concat([
      randomBytes(16),
      Buffer.alloc(8, 0xff),
      Buffer.from('webhooks:write'),
    ]);
    const signed = createHmac('sha256', env.tokenSecret).update(junk).digest('hex');
    assert.deepEqual(verifyToken(`${b64url(junk)}.${signed}`, env), {
      ok: false,
      reason: 'malformed',
    });
  });

  it('never issues an empty scope claim, which would read as full access', () => {
    const env = makeEnv().mcp!;
    assert.throws(() => issueToken(env, Date.now(), []), /at least one data scope/);
    assert.throws(
      () => issueRefreshToken(env, 'cid', Date.now(), undefined, ['webhooks:read']),
      /at least one data scope/,
    );
  });

  it('keeps the scopes in a refresh token; one without them stays full access', () => {
    const env = makeEnv().mcp!;
    const scoped = verifyRefreshToken(
      issueRefreshToken(env, 'cid', Date.now(), undefined, ['data:read:sleep']),
      env,
    );
    assert.ok(scoped.ok);
    assert.deepEqual(scoped.scopes, ['data:read:sleep']);
    const legacy = verifyRefreshToken(issueRefreshToken(env, 'cid'), env);
    assert.ok(legacy.ok);
    assert.equal(legacy.scopes, null);
  });
});

describe('MCP consent with groups', () => {
  let ctx: TestContext;
  before(async () => {
    ctx = await startTestApp();
    await seed(ctx);
  });
  after(async () => {
    await ctx.close();
  });
  beforeEach(async () => {
    await setSharing(ctx, ALL);
  });

  async function register(): Promise<string> {
    const res = await fetch(`${ctx.url}/mcp/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Scoped' }),
    });
    return (await json(res)).client_id as string;
  }

  function pkce() {
    const verifier = b64url(randomBytes(48));
    return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
  }

  async function consent(clientId: string, challenge: string, groups: string[], scope = '') {
    return fetch(`${ctx.url}/mcp/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams([
        ['client_id', clientId],
        ['redirect_uri', REDIRECT],
        ['state', 's'],
        ['code_challenge', challenge],
        ['code_challenge_method', 'S256'],
        ['scope', scope],
        ['password', ctx.env.readSecret],
        ...groups.map((g): [string, string] => ['groups', g]),
      ]).toString(),
      redirect: 'manual',
    });
  }

  async function token(body: Record<string, string>) {
    const res = await fetch(`${ctx.url}/mcp/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
    });
    assert.equal(res.status, 200);
    return json(res);
  }

  /** register, consent with `groups`, exchange the code. */
  async function connect(groups: string[]) {
    const clientId = await register();
    const { verifier, challenge } = pkce();
    const res = await consent(clientId, challenge, groups);
    assert.equal(res.status, 302);
    const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
    const tok = await token({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    return { clientId, tok };
  }

  async function toolNames(accessToken: string): Promise<string[]> {
    const res = await callMcp(ctx.url, accessToken, 'tools/list');
    return ((res.body.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
  }

  it('offers the groups, the unshared ones disabled, pre-checked from the requested scope', async () => {
    await setSharing(ctx, custom('sleep', 'activity'));
    const clientId = await register();
    const { challenge } = pkce();
    const page = await fetch(
      `${ctx.url}/mcp/authorize?` +
        new URLSearchParams({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: REDIRECT,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          scope: 'data:read:sleep',
        }).toString(),
    );
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /name="groups"\s+value="sleep"\s+checked/);
    assert.match(html, /name="groups"\s+value="activity"\s*\/>/);
    assert.match(html, /name="groups"\s+value="stress"\s+disabled/);
    assert.match(html, /Stress \(not shared with this server\)/);
  });

  it('issues a token for the checked groups that sees only their tools and collections', async () => {
    const { tok } = await connect(['sleep']);
    assert.equal(tok.scope, 'data:read:sleep');
    const access = tok.access_token as string;

    const names = await toolNames(access);
    assert.ok(names.includes('list_sleep_sessions'));
    assert.ok(names.includes('get_user_profile'));
    assert.ok(!names.includes('list_daily_stress_burden'));
    assert.ok(!names.includes('list_activities'));
    for (const name of names) {
      const groups = MCP_TOOL_GROUPS[name] ?? [];
      assert.ok(
        groups.some((g) => g === 'basics' || g === 'sleep'),
        name,
      );
    }

    const list = await callMcp(ctx.url, access, 'tools/list');
    const query = (
      list.body.result as { tools: { name: string; inputSchema: unknown }[] }
    ).tools.find((t) => t.name === 'query_collection')!;
    const literals = (
      query.inputSchema as { properties: { collection: { anyOf: { const: string }[] } } }
    ).properties.collection.anyOf.map((l) => l.const);
    assert.ok(literals.includes('sleep_sessions'));
    assert.ok(!literals.includes('daily_stress_burden'));

    const init = await callMcp(ctx.url, access, 'initialize');
    const instructions = (init.body.result as { instructions?: string }).instructions ?? '';
    assert.match(instructions, /Shared, but not granted to this connection: .*stress/);

    const call = await callMcp(ctx.url, access, 'tools/call', {
      name: 'list_daily_stress_burden',
      arguments: {},
    });
    const result = call.body.result as { isError: boolean; content: { text: string }[] };
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /not available to this connection/);

    const sleep = await callMcp(ctx.url, access, 'tools/call', {
      name: 'list_sleep_sessions',
      arguments: {},
    });
    const rows = JSON.parse(
      (sleep.body.result as { content: { text: string }[] }).content[0]!.text,
    ) as { rows: { payload: Record<string, unknown> }[]; withheld?: string[] };
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0]!.payload.sleepMeanStress, null);
    assert.deepEqual(rows.withheld, ['scores', 'stress']);
  });

  it('keeps the groups through a refresh', async () => {
    const { clientId, tok } = await connect(['sleep']);
    const refreshed = await token({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tok.refresh_token as string,
    });
    assert.equal(refreshed.scope, 'data:read:sleep');
    const names = await toolNames(refreshed.access_token as string);
    assert.ok(!names.includes('list_daily_stress_burden'));
  });

  it('grants data:read with every group checked; a token from before scopes reads everything', async () => {
    const { tok } = await connect([
      'scores',
      'heart',
      'heart_rate_minute',
      'sleep',
      'stress',
      'activity',
      'body',
      'logs',
      'assessment',
    ]);
    assert.equal(tok.scope, 'data:read');
    const all = Object.keys(MCP_TOOL_GROUPS).sort();
    assert.deepEqual((await toolNames(tok.access_token as string)).sort(), all);

    const legacy = issueToken(ctx.env.mcp!).accessToken;
    assert.deepEqual((await toolNames(legacy)).sort(), all);
    const init = await callMcp(ctx.url, legacy, 'initialize');
    assert.equal((init.body.result as { instructions?: string }).instructions, undefined);
  });

  it('limits every connection to what the stored policy shares, from the next call on', async () => {
    const legacy = issueToken(ctx.env.mcp!).accessToken;
    await setSharing(ctx, custom('sleep'));
    const names = await toolNames(legacy);
    assert.ok(names.includes('list_sleep_sessions'));
    assert.ok(!names.includes('list_daily_stress_burden'));
    const init = await callMcp(ctx.url, legacy, 'initialize');
    assert.match(
      (init.body.result as { instructions: string }).instructions,
      /Not shared by the user: .*stress/,
    );
  });

  it('refuses a consent without a shared group checked', async () => {
    await setSharing(ctx, custom('sleep'));
    const clientId = await register();
    const { challenge } = pkce();
    for (const groups of [[], ['stress']]) {
      const res = await consent(clientId, challenge, groups);
      assert.equal(res.status, 400, JSON.stringify(groups));
      assert.match(await res.text(), /Check at least one group\./);
    }
  });

  it('keeps full access for client_credentials and announces the scopes', async () => {
    const res = await token({
      grant_type: 'client_credentials',
      client_id: ctx.env.mcp!.clientId,
      client_secret: ctx.env.readSecret,
    });
    assert.equal(res.scope, 'data:read');
    const meta = await json(await fetch(`${ctx.url}/.well-known/oauth-authorization-server`));
    assert.ok((meta.scopes_supported as string[]).includes('data:read:sleep'));
    assert.ok(!(meta.scopes_supported as string[]).includes('webhooks:read'));
  });
});
