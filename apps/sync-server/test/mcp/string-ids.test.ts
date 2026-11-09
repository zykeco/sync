/**
 * The MCP tools serve integer-id rows (old clients) and string-id rows (UUIDs, natural keys) side by side,
 * and return each id exactly as stored.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { createRecordsStore } from '../../src/stores/records.js';
import { callMcp, obtainToken, startTestApp, type TestContext } from '../helpers.js';

const UUID = '019a5e2c-7c1d-7b3e-9f00-1a2b3c4d5e6f';
const DEVICE_UID = 'polar-loop-8F3A21';
const T0 = Date.UTC(2024, 4, 19, 10, 0, 0);

interface ToolCallResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

async function call(ctx: TestContext, token: string, name: string, args: Record<string, unknown>) {
  const { body } = await callMcp(ctx.url, token, 'tools/call', { name, arguments: args });
  return body;
}

function content<T>(body: Record<string, unknown>): T {
  const result = body.result as ToolCallResult;
  assert.ok(result && !result.isError, `expected a tool result, got ${JSON.stringify(body)}`);
  return result.structuredContent as T;
}

describe('MCP tools with integer and string record ids', () => {
  let ctx: TestContext;
  let token: string;

  before(async () => {
    ctx = await startTestApp();
    const store = createRecordsStore(ctx.db);
    await store.upsertBatch(
      'activities',
      [
        {
          id: 700,
          updatedAt: 1,
          payloadVersion: 7,
          payload: { type: 'run', startedAtUtc: T0 - 86_400_000 },
          attachment: { heartRate: [{ offsetMs: 0, bpm: 120 }] },
        },
        {
          id: UUID,
          updatedAt: 1,
          payloadVersion: 7,
          payload: { type: 'ride', startedAtUtc: T0 },
          attachment: { heartRate: [{ offsetMs: 0, bpm: 140 }] },
        },
      ],
      0,
    );
    const minute = (id: number | string, i: number, deviceId: number | string) => ({
      id,
      updatedAt: 1,
      payloadVersion: 7,
      payload: { minuteStartUtc: T0 + i * 60_000, bpmMean: 60 + i, deviceId },
    });
    await store.upsertBatch(
      'heart_rate_minute',
      [minute(400, 0, 1), minute(`${DEVICE_UID}:${T0 + 60_000}`, 1, DEVICE_UID)],
      0,
    );
    const issued = await obtainToken(ctx.url, ctx.env.mcp!.clientId, ctx.env.readSecret);
    token = issued.body.access_token as string;
  });

  after(async () => {
    await ctx.close();
  });

  it('list_activities returns both rows with their ids as stored', async () => {
    const { rows } = content<{ rows: { id: unknown; type: string }[] }>(
      await call(ctx, token, 'list_activities', {}),
    );
    assert.deepEqual(
      rows.map((r) => [r.id, r.type]),
      [
        [UUID, 'ride'],
        [700, 'run'],
      ],
    );
  });

  it('get_activity resolves a string id and an integer id', async () => {
    const byUuid = content<{ activity: { id: unknown; attachment: unknown } | null }>(
      await call(ctx, token, 'get_activity', { id: UUID }),
    );
    assert.equal(byUuid.activity?.id, UUID);
    assert.deepEqual(byUuid.activity?.attachment, { heartRate: [{ offsetMs: 0, bpm: 140 }] });

    const byInt = content<{ activity: { id: unknown } | null }>(
      await call(ctx, token, 'get_activity', { id: 700 }),
    );
    assert.equal(byInt.activity?.id, 700);

    // "700" is not 700: string and integer ids never alias.
    const byIntAsString = content<{ activity: unknown }>(
      await call(ctx, token, 'get_activity', { id: '700' }),
    );
    assert.equal(byIntAsString.activity, null);
  });

  it('get_activity rejects ids outside the protocol', async () => {
    for (const id of ['', 'x'.repeat(129), -1, 1.5]) {
      const body = await call(ctx, token, 'get_activity', { id });
      assert.equal((body.error as { code: number } | undefined)?.code, -32602, JSON.stringify(id));
    }
  });

  it('list_heart_rate_minute filters by an integer or a string deviceId', async () => {
    const byString = content<{ rows: { id: unknown; deviceId: unknown }[] }>(
      await call(ctx, token, 'list_heart_rate_minute', { deviceId: DEVICE_UID }),
    );
    assert.deepEqual(
      byString.rows.map((r) => [r.id, r.deviceId]),
      [[`${DEVICE_UID}:${T0 + 60_000}`, DEVICE_UID]],
    );

    const byInt = content<{ rows: { id: unknown }[] }>(
      await call(ctx, token, 'list_heart_rate_minute', { deviceId: 1 }),
    );
    assert.deepEqual(
      byInt.rows.map((r) => r.id),
      [400],
    );
  });
});
