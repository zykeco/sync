import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { records } from '../../src/db/schema.js';
import { callMcp, obtainToken, startTestApp, type TestContext } from '../helpers.js';

const TZ_BERLIN_WINTER = 60;
const TZ_BERLIN_SUMMER = 120;

/** Insert one generic record, lifting the domain object into `payload`. */
function rec(collection: string, id: number, payload: Record<string, unknown>) {
  return {
    collection,
    id,
    updatedAt: typeof payload.updatedAt === 'number' ? payload.updatedAt : 0,
    payloadVersion: 1,
    payload,
  };
}

async function seed(ctx: TestContext): Promise<void> {
  await ctx.db.insert(records).values([
    rec('user_timezones', 1, {
      timezone: 'Europe/Berlin',
      type: 'initial',
      utcOffsetMinutes: TZ_BERLIN_WINTER,
      effectiveFrom: Date.UTC(2024, 0, 1),
    }),
    rec('user_timezones', 2, {
      timezone: 'Europe/Berlin',
      type: 'dst_change',
      utcOffsetMinutes: TZ_BERLIN_SUMMER,
      effectiveFrom: Date.UTC(2024, 2, 31, 1, 0, 0),
    }),
  ]);

  await ctx.db.insert(records).values(
    rec('user_profile', 1, {
      name: 'Test User',
      birthDate: '1990-01-01',
      height: 1.8,
      weight: 75,
      biologicalGender: 'male',
      maxHeartRate: 190,
      restingHeartRate: 55,
      vo2Max: 45,
      trainingBackground: 'regular',
      sleepGoalMinutes: 480,
      createdAt: Date.UTC(2024, 0, 1),
      updatedAt: Date.UTC(2024, 0, 1),
    }),
  );

  await ctx.db.insert(records).values([
    rec('daily_metrics', 100, {
      isoDate: '2024-05-19',
      metricKey: 'sleep_optimum_s',
      value: 28800,
      createdAt: 0,
      updatedAt: 0,
    }),
    rec('daily_metrics', 101, {
      isoDate: '2024-05-19',
      metricKey: 'steps',
      value: 12345,
      createdAt: 0,
      updatedAt: 0,
    }),
    rec('daily_metrics', 102, {
      isoDate: '2024-05-19',
      metricKey: 'resting_bpm',
      value: 56,
      createdAt: 0,
      updatedAt: 0,
    }),
  ]);

  await ctx.db.insert(records).values(
    rec('weekly_metrics', 200, {
      weekStartIsoDate: '2024-05-13',
      metricKey: 'avg_rhr_bpm',
      value: 58,
      createdAt: 0,
      updatedAt: 0,
    }),
  );

  await ctx.db.insert(records).values(
    rec('daily_stress_burden', 300, {
      isoDate: '2024-05-19',
      timezone: 'Europe/Berlin',
      intervalsRelaxed: 100,
      intervalsBalanced: 100,
      intervalsElevated: 30,
      intervalsHigh: 10,
      intervalsScored: 240,
      meanScore: 45,
      peakScore: 80,
      peakScoreUtc: Date.UTC(2024, 4, 19, 10, 1, 2), // → +02:00 → 12:01:02
      stressBurden: 12.5,
      updatedAt: 0,
    }),
  );

  await ctx.db.insert(records).values([
    rec('heart_rate_minute', 400, {
      minuteStartUtc: Date.UTC(2024, 4, 19, 10, 0, 0),
      bpmMean: 70,
      bpmMin: 65,
      bpmMax: 75,
      sampleCount: 60,
      deviceId: 1,
      updatedAt: 1,
    }),
    rec('heart_rate_minute', 401, {
      minuteStartUtc: Date.UTC(2024, 4, 19, 10, 1, 0),
      bpmMean: 72,
      bpmMin: 66,
      bpmMax: 80,
      sampleCount: 60,
      deviceId: 1,
      updatedAt: 2,
    }),
    rec('heart_rate_minute', 402, {
      minuteStartUtc: Date.UTC(2024, 4, 19, 10, 2, 0),
      bpmMean: 71,
      bpmMin: 65,
      bpmMax: 76,
      sampleCount: 60,
      deviceId: 1,
      updatedAt: 3,
    }),
  ]);

  await ctx.db.insert(records).values(
    rec('hr_zone_history', 500, {
      effectiveFromIsoDate: '2024-01-01',
      zone1: 95,
      zone2: 115,
      zone3: 135,
      zone4: 160,
      zone5: 180,
      createdAt: 0,
    }),
  );

  // Sleep session: sleepOnset 2024-05-19 21:00 UTC (= 23:00+02:00),
  // wakeTime 2024-05-20 05:00 UTC (= 07:00+02:00).
  const sleepOnsetUtc = Math.floor(Date.UTC(2024, 4, 19, 21, 0, 0) / 1000);
  const wakeTimeUtc = Math.floor(Date.UTC(2024, 4, 20, 5, 0, 0) / 1000);
  await ctx.db.insert(records).values(
    rec('sleep_sessions', 600, {
      type: 'night',
      isoDate: '2024-05-19',
      sleepOnsetS: sleepOnsetUtc,
      wakeTimeS: wakeTimeUtc,
      totalInBedS: 28800,
      totalSleepS: 27000,
      wasoS: 1800, // 30 min → 00:30:00
      sleepEfficiency: 0.94,
      restorativeSleepS: 9000, // 02:30:00
      sleepDeficitS: -3600, // -01:00:00
      cycles: [
        { startS: sleepOnsetUtc, endS: sleepOnsetUtc + 3600, stage: 'light' },
        { startS: sleepOnsetUtc + 3600, endS: sleepOnsetUtc + 7200, stage: 'deep' },
      ],
      isManual: 0,
      createdAt: 0,
    }),
  );

  // Activity with a heart-rate attachment (exercised by the activities tools).
  await ctx.db.insert(records).values({
    collection: 'activities',
    id: 700,
    updatedAt: 5,
    payloadVersion: 1,
    payload: {
      type: 'run',
      source: 'watch',
      startedAtUtc: Date.UTC(2024, 4, 19, 6, 0, 0),
      endedAtUtc: Date.UTC(2024, 4, 19, 7, 0, 0),
      createdAt: 0,
      updatedAt: 5,
    },
    attachment: { heartRate: [120, 130, 140] },
  });
}

interface ToolCallResult {
  structuredContent: unknown;
  isError: boolean;
}
function toolResult(body: Record<string, unknown>): ToolCallResult {
  const result = body.result as ToolCallResult;
  assert.ok(result, 'expected jsonrpc result');
  return result;
}

describe('MCP HTTP integration', () => {
  let ctx: TestContext;
  let token: string;

  before(async () => {
    ctx = await startTestApp();
    await seed(ctx);
    const issued = await obtainToken(ctx.url, ctx.env.mcp!.clientId, ctx.env.readSecret);
    assert.equal(issued.status, 200);
    token = issued.body.access_token as string;
  });

  after(async () => {
    await ctx.close();
  });

  it('issues token via OAuth client_credentials', () => {
    assert.match(token, /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
  });

  it('rejects token request with wrong secret', async () => {
    const r = await obtainToken(ctx.url, ctx.env.mcp!.clientId, 'wrong-secret');
    assert.equal(r.status, 401);
    assert.equal(r.body.error, 'invalid_client');
  });

  it('supports HTTP Basic auth for OAuth', async () => {
    const basic = Buffer.from(`${ctx.env.mcp!.clientId}:${ctx.env.readSecret}`).toString('base64');
    const res = await fetch(`${ctx.url}/mcp/oauth/token`, {
      method: 'POST',
      headers: new Headers([
        ['content-type', 'application/x-www-form-urlencoded'],
        ['authorization', `Basic ${basic}`],
      ]),
      body: 'grant_type=client_credentials',
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(body.access_token);
  });

  it('serves OAuth metadata discovery doc (legacy /mcp path)', async () => {
    const res = await fetch(`${ctx.url}/mcp/oauth/.well-known/oauth-authorization-server`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.token_endpoint, `${ctx.url}/mcp/oauth/token`);
    assert.deepEqual(body.grant_types_supported, [
      'authorization_code',
      'client_credentials',
      'refresh_token',
    ]);
  });

  it('serves OAuth metadata at root .well-known', async () => {
    const res = await fetch(`${ctx.url}/.well-known/oauth-authorization-server`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.authorization_endpoint, `${ctx.url}/mcp/authorize`);
    assert.equal(body.token_endpoint, `${ctx.url}/mcp/oauth/token`);
    assert.equal(body.registration_endpoint, `${ctx.url}/mcp/register`);
    assert.deepEqual(body.code_challenge_methods_supported, ['S256']);
  });

  it('serves protected-resource metadata at root .well-known', async () => {
    const res = await fetch(`${ctx.url}/.well-known/oauth-protected-resource`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.resource, `${ctx.url}/mcp`);
    assert.deepEqual(body.authorization_servers, [ctx.url]);
  });

  it('honors X-Forwarded-Proto / X-Forwarded-Host fallback when PUBLIC_URL is unset', async () => {
    const res = await fetch(`${ctx.url}/.well-known/oauth-authorization-server`, {
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'mcp.example.com',
      },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, string>;
    assert.equal(body.issuer, 'https://mcp.example.com');
    assert.equal(body.authorization_endpoint, 'https://mcp.example.com/mcp/authorize');
    assert.equal(body.token_endpoint, 'https://mcp.example.com/mcp/oauth/token');
  });

  it('uses forwarded scheme in WWW-Authenticate resource_metadata', async () => {
    const res = await fetch(`${ctx.url}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'mcp.example.com',
      },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 401);
    assert.match(
      res.headers.get('www-authenticate') ?? '',
      /resource_metadata="https:\/\/mcp\.example\.com\//,
    );
  });

  it('returns WWW-Authenticate with resource_metadata on 401', async () => {
    const res = await fetch(`${ctx.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(res.status, 401);
    const wwwAuth = res.headers.get('www-authenticate') ?? '';
    assert.match(wwwAuth, /^Bearer /);
    assert.match(wwwAuth, /resource_metadata="[^"]+"/);
  });

  it('GET /mcp without auth returns 401 (not 404)', async () => {
    const res = await fetch(`${ctx.url}/mcp`, { method: 'GET' });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /^Bearer /);
  });

  it('GET /mcp with valid auth returns 405 Method Not Allowed', async () => {
    const res = await fetch(`${ctx.url}/mcp`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 405);
    assert.match(res.headers.get('allow') ?? '', /POST/);
  });

  it('OPTIONS /mcp returns CORS preflight headers', async () => {
    const preflightHeaders = new Headers();
    preflightHeaders.set('origin', 'https://claude.ai');
    preflightHeaders.set('access-control-request-method', 'POST');
    preflightHeaders.set('access-control-request-headers', 'authorization, content-type');
    const res = await fetch(`${ctx.url}/mcp`, {
      method: 'OPTIONS',
      headers: preflightHeaders,
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://claude.ai');
    assert.match(res.headers.get('access-control-allow-methods') ?? '', /POST/);
    assert.match(res.headers.get('access-control-allow-headers') ?? '', /authorization/i);
  });

  it('OPTIONS on root .well-known returns CORS preflight', async () => {
    const res = await fetch(`${ctx.url}/.well-known/oauth-authorization-server`, {
      method: 'OPTIONS',
      headers: { origin: 'https://claude.ai' },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://claude.ai');
  });

  it('DELETE /mcp returns 204', async () => {
    const res = await fetch(`${ctx.url}/mcp`, { method: 'DELETE' });
    assert.equal(res.status, 204);
  });

  it('discovery + token responses include CORS allow-origin', async () => {
    const discRes = await fetch(`${ctx.url}/.well-known/oauth-protected-resource`, {
      headers: { origin: 'https://claude.ai' },
    });
    assert.equal(discRes.headers.get('access-control-allow-origin'), 'https://claude.ai');

    const regHeaders = new Headers();
    regHeaders.set('content-type', 'application/json');
    regHeaders.set('origin', 'https://claude.ai');
    const regRes = await fetch(`${ctx.url}/mcp/register`, {
      method: 'POST',
      headers: regHeaders,
      body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }),
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.headers.get('access-control-allow-origin'), 'https://claude.ai');
  });

  it('rejects MCP requests without a bearer token', async () => {
    const res = await fetch(`${ctx.url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(res.status, 401);
  });

  it('rejects MCP requests with a tampered bearer token', async () => {
    const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
    const res = await fetch(`${ctx.url}/mcp`, {
      method: 'POST',
      headers: new Headers([
        ['content-type', 'application/json'],
        ['authorization', `Bearer ${tampered}`],
      ]),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(res.status, 401);
  });

  it('responds to initialize over HTTP', async () => {
    const { status, body } = await callMcp(ctx.url, token, 'initialize');
    assert.equal(status, 200);
    assert.ok((body.result as Record<string, unknown>).protocolVersion);
  });

  it('tools/list returns all 12 tools', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/list');
    const { tools } = body.result as { tools: { name: string }[] };
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'get_activity',
      'get_user_preferences',
      'get_user_profile',
      'list_activities',
      'list_daily_metrics',
      'list_daily_stress_burden',
      'list_heart_rate_minute',
      'list_hr_zone_history',
      'list_sleep_sessions',
      'list_user_timezones',
      'list_weekly_metrics',
      'query_collection',
    ]);
  });

  it('list_activities omits the heart-rate attachment', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_activities',
      arguments: {},
    });
    const rows = (toolResult(body).structuredContent as { rows: Record<string, unknown>[] }).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.attachment, undefined);
    assert.equal(rows[0]!.type, 'run');
  });

  it('get_activity includes the heart-rate attachment', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'get_activity',
      arguments: { id: 700 },
    });
    const activity = (
      toolResult(body).structuredContent as {
        activity: { attachment: { heartRate: number[] } } | null;
      }
    ).activity;
    assert.deepEqual(activity?.attachment, { heartRate: [120, 130, 140] });
  });

  it('query_collection filters by a payload key', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'query_collection',
      arguments: {
        collection: 'daily_metrics',
        filters: [{ key: 'metricKey', op: 'eq', value: 'steps' }],
      },
    });
    const rows = (toolResult(body).structuredContent as { rows: { value: number }[] }).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.value, 12345);
  });

  it('list_user_timezones returns rows', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_user_timezones',
      arguments: {},
    });
    const rows = (toolResult(body).structuredContent as { rows: unknown[] }).rows;
    assert.equal(rows.length, 2);
  });

  it('get_user_profile returns singleton', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'get_user_profile',
      arguments: {},
    });
    const profile = (toolResult(body).structuredContent as { profile: { name: string } | null })
      .profile;
    assert.equal(profile?.name, 'Test User');
  });

  it('list_daily_metrics annotates valueType', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_daily_metrics',
      arguments: { isoDateFrom: '2024-05-19', isoDateTo: '2024-05-19' },
    });
    const rows = (
      toolResult(body).structuredContent as {
        rows: { metricKey: string; valueType: string }[];
      }
    ).rows;
    const byKey = Object.fromEntries(rows.map((r) => [r.metricKey, r.valueType]));
    assert.equal(byKey.sleep_optimum_s, 'seconds');
    assert.equal(byKey.steps, 'count');
    assert.equal(byKey.resting_bpm, 'bpm');
  });

  it('list_weekly_metrics annotates valueType', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_weekly_metrics',
      arguments: {},
    });
    const rows = (toolResult(body).structuredContent as { rows: { valueType: string }[] }).rows;
    assert.equal(rows[0]!.valueType, 'bpm');
  });

  it('list_daily_stress_burden adds peakScoreTz', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_daily_stress_burden',
      arguments: {},
    });
    const rows = (toolResult(body).structuredContent as { rows: { peakScoreTz: string }[] }).rows;
    assert.equal(rows[0]!.peakScoreTz, '2024-05-19T12:01:02+02:00');
  });

  it('list_heart_rate_minute decorates minuteStartTz + paginates by cursor', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_heart_rate_minute',
      arguments: { limit: 2 },
    });
    const result = toolResult(body).structuredContent as {
      rows: { minuteStartTz: string; minuteStartUtc: number }[];
      nextCursor: number | null;
    };
    assert.equal(result.rows.length, 2);
    assert.equal(result.rows[0]!.minuteStartTz, '2024-05-19T12:00:00+02:00');
    assert.equal(result.nextCursor, result.rows[1]!.minuteStartUtc);

    const next = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_heart_rate_minute',
      arguments: { limit: 2, cursor: result.nextCursor },
    });
    const page2 = toolResult(next.body).structuredContent as {
      rows: { id: number }[];
      nextCursor: number | null;
    };
    assert.equal(page2.rows.length, 1);
    assert.equal(page2.nextCursor, null);
  });

  it('list_sleep_sessions decorates timezone + duration fields', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_sleep_sessions',
      arguments: {},
    });
    const rows = (
      toolResult(body).structuredContent as {
        rows: {
          payload: {
            sleepOnsetTz: string;
            wakeTimeTz: string;
            wasoR: string;
            restorativeSleepR: string;
            sleepDeficitR: string;
            cycles: { startTz: string; endTz: string }[];
          };
        }[];
      }
    ).rows;
    const p = rows[0]!.payload;
    assert.equal(p.sleepOnsetTz, '2024-05-19T23:00:00+02:00');
    assert.equal(p.wakeTimeTz, '2024-05-20T07:00:00+02:00');
    assert.equal(p.wasoR, '00:30:00');
    assert.equal(p.restorativeSleepR, '02:30:00');
    assert.equal(p.sleepDeficitR, '-01:00:00');
    assert.equal(p.cycles[0]!.startTz, '2024-05-19T23:00:00+02:00');
    assert.equal(p.cycles[0]!.endTz, '2024-05-20T00:00:00+02:00');
  });

  it('list_hr_zone_history returns rows', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_hr_zone_history',
      arguments: {},
    });
    const rows = (toolResult(body).structuredContent as { rows: unknown[] }).rows;
    assert.equal(rows.length, 1);
  });

  it('invalid tool args return JSON-RPC invalid_params', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_daily_metrics',
      arguments: { isoDateFrom: 'not-a-date' },
    });
    assert.ok((body.error as { code: number }).code === -32602);
  });

  it('PUBLIC_URL overrides request URL + forwarded headers for the issuer', async () => {
    const otherCtx = await startTestApp({ publicUrl: 'https://mcp.example.com' });
    try {
      // No forwarded headers at all — PUBLIC_URL should still win.
      const r1 = await fetch(`${otherCtx.url}/.well-known/oauth-authorization-server`);
      const b1 = (await r1.json()) as Record<string, string>;
      assert.equal(b1.issuer, 'https://mcp.example.com');
      assert.equal(b1.authorization_endpoint, 'https://mcp.example.com/mcp/authorize');
      assert.equal(b1.token_endpoint, 'https://mcp.example.com/mcp/oauth/token');
      assert.equal(b1.registration_endpoint, 'https://mcp.example.com/mcp/register');

      // Conflicting forwarded headers must NOT override PUBLIC_URL.
      const r2 = await fetch(`${otherCtx.url}/.well-known/oauth-authorization-server`, {
        headers: {
          'x-forwarded-proto': 'http',
          'x-forwarded-host': 'attacker.example.com',
        },
      });
      const b2 = (await r2.json()) as Record<string, string>;
      assert.equal(b2.issuer, 'https://mcp.example.com');

      // Same precedence on WWW-Authenticate.
      const r3 = await fetch(`${otherCtx.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(r3.status, 401);
      assert.match(
        r3.headers.get('www-authenticate') ?? '',
        /resource_metadata="https:\/\/mcp\.example\.com\//,
      );
    } finally {
      await otherCtx.close();
    }
  });

  it('MCP endpoint is disabled when MCP_ENABLED=false', async () => {
    const offCtx = await startTestApp({ mcpEnabled: false });
    try {
      const res = await fetch(`${offCtx.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      });
      assert.equal(res.status, 404);
    } finally {
      await offCtx.close();
    }
  });
});
