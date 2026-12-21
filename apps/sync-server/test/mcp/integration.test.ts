import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { LogFieldRead } from '@zykeco/sync-protocol';

import { records } from '../../src/db/schema.js';
import { callMcp, obtainToken, startTestApp, type TestContext } from '../helpers.js';

const TZ_BERLIN_WINTER = 60;
const TZ_BERLIN_SUMMER = 120;

/**
 * The Daily Log's configuration exactly as the app projects it onto the profile:
 * a JSON *string* whose `fields` entry is a second JSON string nested inside it.
 * Only user-authored definitions travel, so `magnesium` — a shipped catalog
 * entry the user favourited but never re-worded — appears in the favourites list
 * with no definition body of its own.
 *
 * The definition carries both field shapes a reader has to survive: a `dose`
 * whose number means nothing without its `unit`, and a `select` whose stored
 * value is a stable key that only its `options` can turn back into a word.
 */
const CUSTOM_LOG_DEFINITIONS = JSON.stringify([
  {
    id: 'usr_sertraline',
    source: 'user',
    label: 'Sertraline 50 mg',
    category: 'medication',
    fields: JSON.stringify([
      { id: 'dose', kind: 'dose', label: { kind: 'text', text: 'Dose' }, unit: 'mg' },
      {
        id: 'sideEffects',
        kind: 'select',
        label: { kind: 'text', text: 'Side effects' },
        options: [
          { value: 'none', label: { kind: 'text', text: 'None' } },
          { value: 'nausea', label: { kind: 'text', text: 'Nausea' } },
        ],
      },
    ]),
    affectsBaseline: 0,
    favoriteOrder: 0,
    archivedAt: null,
    createdAt: Date.UTC(2024, 0, 1),
    updatedAt: Date.UTC(2024, 0, 1),
  },
]);
const FAVORITE_LOG_DEFINITIONS = JSON.stringify(['usr_sertraline', 'magnesium']);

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
      // The Daily Log's configuration rides the profile as two JSON *strings*,
      // exactly as the app projects them — `fields` is a second string nested
      // inside the first, which is what `readLogDefinitions` has to unwrap.
      customLogDefinitions: CUSTOM_LOG_DEFINITIONS,
      favoriteLogDefinitions: FAVORITE_LOG_DEFINITIONS,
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

  await ctx.db.insert(records).values(
    rec('spo2_readings', 450, {
      measuredAtUtc: Date.UTC(2024, 4, 19, 10, 0, 0),
      value: 97,
      source: 'automatic',
      deviceId: '0851550',
      updatedAt: 1,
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

  // Five Daily Log entries: three a reader can present, two it must refuse.
  //
  // 800 names a definition the user authored, so its label and fields resolve
  // off the profile; it also stores `sideEffects` as the bare option key
  // `nausea`, which is all an entry ever holds for a `select`. 801 names a
  // catalog slug that never travels and carries its `values` as the raw JSON
  // *string* SQLite holds, which the read is expected to tolerate. 802 names the
  // same authored definition as 800 — two rows against one definition is what
  // makes "the metadata is serialised once, not per row" a testable claim.
  //
  // 803 and 804 are the two ways a stored row loses its identity: an `isoDate`
  // that is not shaped like a day, and a missing `definitionId`. They sit in the
  // seed rather than in one test because every list assertion in the file should
  // be standing on a filtered page. 803's `2024-5-19` is the nastier half: it
  // sorts ABOVE every well-formed day here, since SQLite compares the strings
  // character by character and `5` beats `0`, so a row that slipped through the
  // narrowing would lead the page and be read as the newest entry the user made.
  await ctx.db.insert(records).values([
    rec('log_entries', 800, {
      definitionId: 'usr_sertraline',
      isoDate: '2024-05-19',
      recordedAt: Date.UTC(2024, 4, 19, 18, 30, 0), // → +02:00 → 20:30:00
      values: { dose: 50, sideEffects: 'nausea' },
      source: 'user',
      createdAt: 0,
      updatedAt: 10,
    }),
    rec('log_entries', 801, {
      definitionId: 'magnesium',
      isoDate: '2024-05-18',
      recordedAt: Date.UTC(2024, 4, 18, 20, 0, 0), // → +02:00 → 22:00:00
      values: '{"count":2}',
      source: 'user',
      createdAt: 0,
      updatedAt: 11,
    }),
    rec('log_entries', 802, {
      definitionId: 'usr_sertraline',
      isoDate: '2024-05-17',
      recordedAt: Date.UTC(2024, 4, 17, 7, 15, 0), // → +02:00 → 09:15:00
      values: { dose: 25 },
      source: 'user',
      createdAt: 0,
      updatedAt: 12,
    }),
    rec('log_entries', 803, {
      definitionId: 'usr_sertraline',
      isoDate: '2024-5-19', // not a day: single-digit month and day
      recordedAt: Date.UTC(2024, 4, 19, 6, 0, 0),
      values: { dose: 10 },
      source: 'user',
      createdAt: 0,
      updatedAt: 13,
    }),
    rec('log_entries', 804, {
      // No `definitionId` at all, so the row names nothing a reader could
      // attribute it to — the other half of what `readLogEntry` refuses.
      isoDate: '2024-05-17',
      recordedAt: Date.UTC(2024, 4, 17, 6, 0, 0),
      values: { count: 1 },
      source: 'user',
      createdAt: 0,
      updatedAt: 14,
    }),
  ]);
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

/** The decorated shape `list_log_entries` returns — several assertions read it. */
interface LogEntryRow {
  id: number;
  definitionId: string;
  isoDate: string;
  values: Record<string, number | string>;
  recordedAtTz: string | null;
  definitionLabel: string | null;
}

/**
 * The whole tool result, not just its rows.
 *
 * Field metadata now travels once in a sibling map keyed by `definitionId`
 * instead of on every row, so a test that wants a unit has to look it up exactly
 * the way a client does. Returning the envelope rather than the rows is what
 * keeps that lookup honest — a helper that unwrapped `rows` would let the
 * assertions quietly reach for a shape the tool no longer emits.
 */
interface LogEntriesResult {
  rows: LogEntryRow[];
  definitions: Record<string, { label: string | null; fields: LogFieldRead[] | null }>;
}

async function listLogEntries(
  ctx: TestContext,
  token: string,
  args: Record<string, unknown> = {},
): Promise<LogEntriesResult> {
  const { body } = await callMcp(ctx.url, token, 'tools/call', {
    name: 'list_log_entries',
    arguments: args,
  });
  return toolResult(body).structuredContent as LogEntriesResult;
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

  it('tools/list returns all 14 tools', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/list');
    const { tools } = body.result as { tools: { name: string }[] };
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'get_activity',
      'get_user_preferences',
      'get_user_profile',
      'list_activities',
      'list_assessments',
      'list_daily_metrics',
      'list_daily_stress_burden',
      'list_heart_rate_minute',
      'list_hr_zone_history',
      'list_log_entries',
      'list_sleep_sessions',
      'list_spo2_readings',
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

  it('get_user_profile passes the Daily Log columns through as raw JSON strings', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'get_user_profile',
      arguments: {},
    });
    const profile = (
      toolResult(body).structuredContent as {
        profile: { customLogDefinitions: string; favoriteLogDefinitions: string } | null;
      }
    ).profile;
    // The profile tool lifts the payload verbatim; unwrapping those two strings
    // is `readLogDefinitions`' job, and only `list_log_entries` needs it done.
    assert.equal(profile?.customLogDefinitions, CUSTOM_LOG_DEFINITIONS);
    assert.equal(profile?.favoriteLogDefinitions, FAVORITE_LOG_DEFINITIONS);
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

  it('list_spo2_readings returns readings with measuredAtTz and filters by source', async () => {
    const list = async (args: Record<string, unknown>) => {
      const { body } = await callMcp(ctx.url, token, 'tools/call', {
        name: 'list_spo2_readings',
        arguments: args,
      });
      return (
        toolResult(body).structuredContent as { rows: { value: number; measuredAtTz: string }[] }
      ).rows;
    };
    const rows = await list({ source: 'automatic' });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.value, 97);
    assert.equal(rows[0]!.measuredAtTz, '2024-05-19T12:00:00+02:00');
    assert.deepEqual(await list({ source: 'on_demand' }), []);
    assert.equal((await list({ deviceId: '0851550' })).length, 1);
  });

  it('list_spo2_readings refuses a numeric deviceId instead of finding nothing', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_spo2_readings',
      arguments: { deviceId: 851550 },
    });
    assert.ok(body.error ?? toolResult(body).isError);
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

  it('list_log_entries orders by day descending and decorates recordedAtTz', async () => {
    const { rows } = await listLogEntries(ctx, token);
    assert.deepEqual(
      rows.map((r) => r.isoDate),
      ['2024-05-19', '2024-05-18', '2024-05-17'],
    );
    assert.equal(rows[0]!.recordedAtTz, '2024-05-19T20:30:00+02:00');
    assert.equal(rows[1]!.recordedAtTz, '2024-05-18T22:00:00+02:00');
  });

  it('list_log_entries drops a stored row its own narrowing rejected', async () => {
    const { rows } = await listLogEntries(ctx, token);
    // 803 (`2024-5-19`) and 804 (no `definitionId`) are both selected by the
    // query and both refused by `readLogEntry`. Dropping them is the point: the
    // row builder lifts the RAW payload, so a row kept here would arrive still
    // carrying the very `2024-5-19` that got it rejected — leading the page,
    // since that string sorts above every real day, and read as the newest thing
    // the user logged. A row with no identity cannot be attributed, cannot be
    // ordered and cannot honestly be shown, so it is not shown.
    assert.deepEqual(
      rows.map((r) => r.id),
      [800, 801, 802],
    );
    assert.ok(!rows.some((r) => r.isoDate === '2024-5-19'));
    assert.ok(rows.every((r) => typeof r.definitionId === 'string' && r.definitionId.length > 0));
  });

  it('list_log_entries resolves definitionLabel only for authored definitions', async () => {
    const { rows } = await listLogEntries(ctx, token);
    assert.equal(rows[0]!.definitionLabel, 'Sertraline 50 mg');
    // An untouched catalog entry is deliberately absent from the profile, so
    // `null` is the answer rather than a miss: its wording is translated content
    // the server never sees, and the slug itself already says what it is.
    assert.equal(rows[1]!.definitionLabel, null);
  });

  it('list_log_entries returns the definition fields that make `values` readable', async () => {
    const { rows, definitions } = await listLogEntries(ctx, token);
    const dose = definitions[rows[0]!.definitionId]?.fields?.find((f) => f.id === 'dose');
    // The unit is the whole point of carrying this: `{ dose: 50 }` on its own is
    // a number a reader would have to guess at, and guessing milligrams on a
    // medication is exactly the failure the metadata exists to prevent.
    assert.equal(dose?.unit, 'mg');
    assert.equal(dose?.kind, 'dose');
    assert.equal(dose?.label, 'Dose');
  });

  it('list_log_entries omits an untouched catalog entry from the definitions map', async () => {
    const { rows, definitions } = await listLogEntries(ctx, token);
    // The row still comes back — the entry is real user data — but nothing about
    // its definition does, for the same reason the label is null: a catalog
    // definition the user never re-worded is deliberately never projected, so
    // the server holds no fields for it either. An absent key is therefore the
    // normal case rather than a miss, and it means "this server cannot tell you
    // the unit" — something a reader has to say out loud rather than fill in.
    assert.equal(rows[1]!.definitionId, 'magnesium');
    assert.equal(rows[1]!.definitionLabel, null);
    assert.equal(definitions.magnesium, undefined);
  });

  it('list_log_entries returns each definition once rather than once per row', async () => {
    const { rows, definitions } = await listLogEntries(ctx, token, {
      definitionId: 'usr_sertraline',
    });
    // Two rows, one definition. Keying the metadata by id is what makes the
    // duplication impossible rather than merely unlikely: the fields and their
    // select options are serialised once however long the page grows, and the
    // MCP server would otherwise have paid for every copy twice over, once
    // through the textual surface and once through the structured one.
    assert.deepEqual(
      rows.map((r) => r.id),
      [800, 802],
    );
    assert.deepEqual(Object.keys(definitions), ['usr_sertraline']);
    assert.equal(definitions.usr_sertraline?.label, 'Sertraline 50 mg');
    assert.deepEqual(
      definitions.usr_sertraline?.fields?.map((f) => f.id),
      ['dose', 'sideEffects'],
    );
    // Gone from the row, not just unread: a row still carrying its own copy
    // would keep paying exactly the cost the map exists to remove.
    for (const row of rows) {
      assert.ok(!Object.hasOwn(row, 'definitionFields'));
    }
  });

  it('list_log_entries carries the options that resolve a stored select key', async () => {
    const { rows, definitions } = await listLogEntries(ctx, token);
    const sideEffects = definitions[rows[0]!.definitionId]?.fields?.find(
      (f) => f.id === 'sideEffects',
    );
    assert.equal(sideEffects?.kind, 'select');
    assert.deepEqual(sideEffects?.options, [
      { value: 'none', label: 'None' },
      { value: 'nausea', label: 'Nausea' },
    ]);
    // The entry stores the stable key and never the display text, so this lookup
    // is the only path from a logged `nausea` to a word worth showing a user.
    const stored = rows[0]!.values.sideEffects;
    assert.equal(sideEffects?.options?.find((o) => o.value === stored)?.label, 'Nausea');
  });

  it('list_log_entries normalises a string `values` column into an object', async () => {
    const { rows } = await listLogEntries(ctx, token);
    assert.deepEqual(rows[0]!.values, { dose: 50, sideEffects: 'nausea' });
    assert.deepEqual(rows[1]!.values, { count: 2 });
  });

  it('list_log_entries filters by definitionId', async () => {
    const { rows } = await listLogEntries(ctx, token, { definitionId: 'usr_sertraline' });
    // 803 names this definition too and is dropped on the way out, so the filter
    // narrowing to a single definition does not narrow past the shape check.
    assert.deepEqual(
      rows.map((r) => r.id),
      [800, 802],
    );
  });

  it('list_log_entries filters by day range', async () => {
    // `2024-5-19` compares greater than `2024-05-19`, so 803 is inside this
    // window as far as SQLite is concerned and is refused afterwards instead.
    const { rows: from } = await listLogEntries(ctx, token, { isoDateFrom: '2024-05-19' });
    assert.deepEqual(
      from.map((r) => r.id),
      [800],
    );
    const { rows: to } = await listLogEntries(ctx, token, { isoDateTo: '2024-05-18' });
    assert.deepEqual(
      to.map((r) => r.id),
      [801, 802],
    );
  });

  it('query_collection accepts the log_entries collection', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'query_collection',
      arguments: {
        collection: 'log_entries',
        filters: [{ key: 'definitionId', op: 'eq', value: 'magnesium' }],
      },
    });
    const rows = (toolResult(body).structuredContent as { rows: { isoDate: string }[] }).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.isoDate, '2024-05-18');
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

/**
 * A store of its own, because both cases need `log_entries` rows and a profile
 * the shared fixture deliberately does not have — and adding them there would
 * renumber the pages every other Daily Log test asserts on.
 */
describe('MCP list_log_entries — hostile and malformed payloads', () => {
  let ctx: TestContext;
  let token: string;

  before(async () => {
    ctx = await startTestApp();
    await ctx.db.insert(records).values([
      rec('user_profile', 1, {
        customLogDefinitions: JSON.stringify([
          { id: '__proto__', source: 'user', label: 'Hostile', fields: null },
          {
            id: 'usr_ok',
            source: 'user',
            label: 'Fine',
            fields: JSON.stringify([{ id: 'dose', kind: 'dose', label: 'Dose', unit: 'mg' }]),
          },
        ]),
        favoriteLogDefinitions: '[]',
      }),
      // Identity narrows cleanly, so the row is returned — but `recordedAt`,
      // `source` and `createdAt` are all the wrong type and narrow to null.
      rec('log_entries', 900, {
        definitionId: 'usr_ok',
        isoDate: '2024-05-20',
        recordedAt: 'yesterday',
        values: { dose: 50 },
        source: 42,
        createdAt: 'nope',
        updatedAt: 7,
      }),
      // A definition id that is a prototype key rather than a name.
      rec('log_entries', 901, {
        definitionId: '__proto__',
        isoDate: '2024-05-19',
        recordedAt: Date.UTC(2024, 4, 19, 7, 30, 0),
        values: { dose: 1 },
        source: 'user',
        createdAt: 1,
        updatedAt: 1,
      }),
    ]);
    const issued = await obtainToken(ctx.url, ctx.env.mcp!.clientId, ctx.env.readSecret);
    token = issued.body.access_token as string;
  });

  after(async () => {
    await ctx.close();
  });

  it('replaces a malformed scalar with the null its own narrowing produced', async () => {
    const { rows } = await listLogEntries(ctx, token);
    const row = rows.find((r) => r.id === 900)!;

    // `flatten` lifts the payload verbatim, so before the known fields were
    // re-stated from the narrowing this row went out saying
    // `recordedAt: 'yesterday'` while `recordedAtTz` reported null beside it —
    // the row contradicting its own decoration.
    assert.equal(row.recordedAt, null);
    assert.equal(row.recordedAtTz, null);
    assert.equal(row.source, null);
    assert.equal(row.createdAt, null);
    // The identity fields narrowing accepted survive as themselves.
    assert.equal(row.isoDate, '2024-05-20');
    assert.equal(row.definitionId, 'usr_ok');
  });

  it('carries a definition id of __proto__ as data rather than losing it', async () => {
    const { rows, definitions } = await listLogEntries(ctx, token);

    // Built by assigning into an object literal, `definitions['__proto__'] = …`
    // would hit the prototype setter: the metadata disappears from the response
    // and the object's prototype is rewritten instead of a key being added.
    assert.ok(Object.prototype.hasOwnProperty.call(definitions, '__proto__'));
    assert.equal(definitions['__proto__']!.label, 'Hostile');
    assert.equal(rows.find((r) => r.id === 901)!.definitionLabel, 'Hostile');
    // And nothing leaked onto an ordinary object's prototype chain.
    assert.equal(({} as Record<string, unknown>).label, undefined);
  });
});
