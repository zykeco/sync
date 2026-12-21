import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ApiError,
  assertCursorState,
  buildOpenApiDocument,
  canonicalMetricKey,
  createTimezoneResolver,
  dataRouteTable,
  webhookRouteTable,
  WEBHOOK_EVENT_TYPES,
  decodeFeedCursor,
  decodeListCursor,
  encodeFeedCursor,
  encodeListCursor,
  formatHmsFromSeconds,
  formatTzIso,
  inferValueType,
  metricKeyAliases,
  parseRawFilter,
} from '../src/index.js';
import { parseInstant, parseIsoDate } from '../src/read/ranges.js';
import { idCandidates } from '../src/read/records.js';
import { createConformanceHarness } from './harness.js';

const SHOWN = { epoch: 7, scoreHidden: false };
const HIDDEN = { epoch: 7, scoreHidden: true };

describe('cursors', () => {
  it('round-trip list keys with their JSON types and the state they were issued in', () => {
    const raw = encodeListCursor('daily-metrics', HIDDEN, 'desc', ['2026-12-01', 'rhr', 5]);
    assert.deepEqual(decodeListCursor(raw, 'daily-metrics', 'desc', 3), {
      epoch: 7,
      scoreHidden: true,
      access: '*',
      keys: ['2026-12-01', 'rhr', 5],
    });
  });

  it('carry a restricted sharing access, and only a restricted one', () => {
    const scoped = { ...SHOWN, access: 'basics.sleep' };
    const raw = encodeListCursor('daily-metrics', scoped, 'desc', ['a', 1]);
    assert.equal(decodeListCursor(raw, 'daily-metrics', 'desc', 2).access, 'basics.sleep');
    const full = encodeListCursor('daily-metrics', { ...SHOWN, access: '*' }, 'desc', ['a', 1]);
    // Full access writes no field: the cursor is exactly the one issued before sharing existed.
    assert.equal(full, encodeListCursor('daily-metrics', SHOWN, 'desc', ['a', 1]));
    assert.equal(decodeFeedCursor(encodeFeedCursor(scoped, 3)).access, 'basics.sleep');
    const forged = Buffer.from(
      JSON.stringify({ t: 'feed', e: 7, h: 0, a: 5, s: 1 }),
      'utf8',
    ).toString('base64url');
    assert.throws(() => decodeFeedCursor(forged), /invalid cursor/);
  });

  it('refuse another resource, order, key count or garbage', () => {
    const raw = encodeListCursor('daily-metrics', SHOWN, 'desc', ['a', 1]);
    assert.throws(() => decodeListCursor(raw, 'weekly-metrics', 'desc', 2), /invalid cursor/);
    assert.throws(() => decodeListCursor(raw, 'daily-metrics', 'asc', 2), /other sort order/);
    assert.throws(() => decodeListCursor(raw, 'daily-metrics', 'desc', 3), /invalid cursor/);
    assert.throws(() => decodeListCursor('%%%', 'daily-metrics', 'desc', 2), /invalid cursor/);
    assert.throws(() => decodeFeedCursor(raw), /invalid cursor/);
  });

  it('answer 400, not a store error, for an id the store cannot hold', () => {
    const forged = (k: unknown[], extra: Record<string, unknown> = {}) =>
      Buffer.from(
        JSON.stringify({ t: 'list', r: 'records/x', e: 7, h: 0, o: 'asc', k, ...extra }),
      ).toString('base64url');
    for (const id of [1.5, -1, 2 ** 53, '', 'x'.repeat(129), null, true]) {
      assert.throws(
        () => decodeListCursor(forged([id]), 'records/x', 'asc', 1),
        (e: unknown) => e instanceof ApiError && e.status === 400,
        String(id),
      );
    }
    assert.throws(() => decodeListCursor(forged([1], { h: 2 }), 'records/x', 'asc', 1), /invalid/);
    assert.deepEqual(decodeListCursor(forged(['x'.repeat(128)]), 'records/x', 'asc', 1).keys, [
      'x'.repeat(128),
    ]);
  });

  it('expire on another epoch, score visibility or sharing access', () => {
    assert.doesNotThrow(() => assertCursorState(SHOWN, { ...SHOWN }));
    assert.doesNotThrow(() => assertCursorState(SHOWN, { ...SHOWN, access: '*' }));
    for (const current of [
      HIDDEN,
      { epoch: 8, scoreHidden: false },
      { ...SHOWN, access: 'basics.sleep' },
    ]) {
      assert.throws(
        () => assertCursorState(SHOWN, current),
        (e: unknown) => e instanceof ApiError && e.status === 410 && e.code === 'cursor_expired',
      );
    }
  });

  it('round-trip the feed position with its state', () => {
    assert.deepEqual(decodeFeedCursor(encodeFeedCursor(HIDDEN, 42)), {
      epoch: 7,
      scoreHidden: true,
      access: '*',
      seq: 42,
    });
  });
});

describe('ranges', () => {
  it('accept ISO dates and instants as ms or ISO date-times with a zone', () => {
    assert.equal(parseIsoDate('from', '2026-12-01'), '2026-12-01');
    assert.throws(() => parseIsoDate('from', '2026-12-1'));
    assert.equal(parseInstant('from', '1764547200000'), 1764547200000);
    assert.equal(parseInstant('from', '2026-12-01T01:00:00+01:00'), Date.UTC(2026, 11, 1));
    assert.throws(() => parseInstant('from', '2026-12-01T00:00:00'), /zone/);
    assert.throws(() => parseInstant('from', '2026-12-01'), /zone/);
  });

  it('refuse days the calendar does not have instead of rolling them over', () => {
    for (const day of ['2024-02-29', '2000-02-29', '0000-02-29', '2026-12-31', '2026-04-30']) {
      assert.equal(parseIsoDate('from', day), day);
    }
    for (const day of [
      '2026-02-30',
      '2025-02-29',
      '1900-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
    ]) {
      assert.throws(() => parseIsoDate('from', day), /ISO date/, day);
    }
    assert.equal(
      parseInstant('from', '2024-02-29T23:59:59.999Z'),
      Date.UTC(2024, 1, 29, 23, 59, 59, 999),
    );
    assert.equal(parseInstant('from', '2026-12-01T10:00+14:00'), Date.UTC(2026, 11, 0, 20));
    for (const instant of [
      '2026-02-30T00:00:00Z',
      '2026-12-01T24:00:00Z',
      '2026-12-01T10:60:00Z',
      '2026-12-01T10:00:60Z',
      '2026-12-01T10:00:00+24:00',
      '2026-12-01T10:00:00+01:60',
    ]) {
      assert.throws(() => parseInstant('from', instant), /zone/, instant);
    }
  });
});

describe('raw filters', () => {
  it('parse key, op and a number or a text value', () => {
    assert.deepEqual(parseRawFilter('value:gte:5'), { key: 'value', op: 'gte', value: 5 });
    assert.deepEqual(parseRawFilter('isoDate:eq:2026-12-01'), {
      key: 'isoDate',
      op: 'eq',
      value: '2026-12-01',
    });
    assert.deepEqual(parseRawFilter('note:eq:"5"'), { key: 'note', op: 'eq', value: '5' });
    assert.deepEqual(parseRawFilter('note:eq:a:b'), { key: 'note', op: 'eq', value: 'a:b' });
    assert.throws(() => parseRawFilter('value'), /key:op:value/);
    assert.throws(() => parseRawFilter('a.b:eq:1'), /top-level/);
    assert.throws(() => parseRawFilter('value:ne:1'), /op is one of/);
  });
});

describe('ids in paths', () => {
  it('match an integer id and the same text for all-digit segments', () => {
    assert.deepEqual(idCandidates('17'), [17, '17']);
    assert.deepEqual(idCandidates('017'), ['017']);
    assert.deepEqual(idCandidates('rhr:2026-12-01'), ['rhr:2026-12-01']);
    assert.deepEqual(idCandidates('99999999999999999999'), ['99999999999999999999']);
  });
});

describe('metric keys and value types', () => {
  it('rename the legacy Load keys and match both spellings', () => {
    assert.equal(canonicalMetricKey('body_load_score'), 'load_score');
    assert.equal(canonicalMetricKey('rhr'), 'rhr');
    assert.deepEqual(metricKeyAliases('body_load_cardio'), ['load_cardio', 'body_load_cardio']);
    assert.deepEqual(metricKeyAliases('rhr'), ['rhr']);
  });

  it('infer value types from overrides and suffixes', () => {
    assert.equal(inferValueType('vo2_max'), 'ml/kg/min');
    assert.equal(inferValueType('sleep_optimum_s'), 'seconds');
    // Old-app and new-app rows share one stored scale, so both spellings read the same.
    assert.equal(inferValueType('load_score'), 'score');
    for (const key of ['spo2', 'spo2_low', 'spo2_day_avg', 'spo2_day_min', 'spo2_day_max']) {
      assert.equal(inferValueType(key), 'percent');
    }
    assert.equal(inferValueType('body_load_score'), 'score');
    assert.equal(inferValueType('constructor'), 'unknown');
  });
});

describe('time formatting', () => {
  it('formats instants with an offset and durations as hh:mm:ss', () => {
    assert.equal(formatTzIso(1716115262000, 120), '2024-05-19T12:41:02+02:00');
    assert.equal(formatTzIso(1716115262000, -330), '2024-05-19T05:11:02-05:30');
    assert.equal(formatHmsFromSeconds(90061), '25:01:01');
    assert.equal(formatHmsFromSeconds(-61), '-00:01:01');
  });

  it('resolve the zone of an instant, the oldest before the history starts', () => {
    const tz = createTimezoneResolver([
      { timezone: 'America/New_York', offset: -300, effective_from: 2_000 },
      { timezone: 'Europe/Berlin', offset: 60, effective_from: 1_000 },
      { timezone: 'Broken', offset: 0, effective_from: null },
    ]);
    assert.equal(tz.resolveAt(2_500)?.timezone, 'America/New_York');
    assert.equal(tz.resolveAt(1_500)?.timezone, 'Europe/Berlin');
    assert.equal(tz.resolveAt(0)?.timezone, 'Europe/Berlin');
    assert.equal(createTimezoneResolver([]).isoAt(0), null);
  });
});

describe('OpenAPI document', () => {
  it('documents every route once, with unique operation ids', () => {
    const doc = buildOpenApiDocument({ server: 'self-hosted', url: 'https://sync.example' });
    const operations = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods as Record<string, { operationId: string }>).map(([method, op]) => ({
        key: `${method} ${path}`,
        operationId: op.operationId,
      })),
    );
    assert.equal(operations.length, dataRouteTable().length + webhookRouteTable().length + 1);
    const operationIds = operations.map((o) => o.operationId);
    assert.equal(new Set(operationIds).size, operationIds.length);
    for (const key of [
      'get /v1/webhooks',
      'post /v1/webhooks',
      'get /v1/webhooks/{id}',
      'patch /v1/webhooks/{id}',
      'delete /v1/webhooks/{id}',
      'post /v1/webhooks/{id}/deliveries/{deliveryId}/retry',
    ]) {
      assert.ok(
        operations.some((o) => o.key === key),
        `missing ${key}`,
      );
    }
    assert.deepEqual(Object.keys(doc.webhooks ?? {}).sort(), [...WEBHOOK_EVENT_TYPES].sort());
    for (const event of Object.values(doc.webhooks ?? {})) {
      const post = (event as { post: { security: unknown[]; parameters: { name: string }[] } })
        .post;
      assert.deepEqual(post.security, [], 'signed, not a bearer token');
      assert.deepEqual(
        post.parameters.map((p) => p.name),
        ['webhook-id', 'webhook-timestamp', 'webhook-signature'],
      );
    }
    assert.equal(doc.servers[0]!.url, 'https://sync.example');
    assert.ok(Object.keys(doc.paths).every((p) => !p.includes(':')));
    // Serializable: TypeBox's symbol keys are gone, no undefined left behind.
    assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc);

    const without = buildOpenApiDocument({
      server: 'zyke-cloud',
      url: 'https://api.example',
      webhooks: false,
    });
    assert.ok(!Object.keys(without.paths).some((p) => p.startsWith('/v1/webhooks')));
    assert.equal('webhooks' in without, false);
  });
});

describe('mounting', () => {
  it('claims no path outside /v1/data, /v1/whoami and /v1/openapi.json', async () => {
    const h = await createConformanceHarness();
    try {
      const res = await h.request('/v1/health');
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'ok');
      assert.equal(
        (await h.request('/v1/sync/daily_metrics/batch', { method: 'POST' })).status,
        404,
      );
    } finally {
      await h.close();
    }
  });

  it('prefers the integer id when an integer and a text id share the digits', async () => {
    const h = await createConformanceHarness();
    try {
      const token = await h.token(['data:read']);
      const rec = (id: number | string, title: string) =>
        ({ id, updatedAt: 1, payloadVersion: 7, payload: { title, startedAtUtc: 1 } }) as never;
      await h.push('activities', [rec('5', 'text'), rec(5, 'integer')]);
      const res = await h.request('/v1/data/activities/5', {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = (await res.json()) as { data: { id: unknown; title: string } };
      assert.deepEqual([body.data.id, body.data.title], [5, 'integer']);
      const list = await h.request('/v1/data/activities?order=asc', {
        headers: { authorization: `Bearer ${token}` },
      });
      const ids = ((await list.json()) as { data: { id: unknown }[] }).data.map((r) => r.id);
      assert.deepEqual(ids, [5, '5']);
    } finally {
      await h.close();
    }
  });
});
