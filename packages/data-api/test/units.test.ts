import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildOpenApiDocument,
  canonicalMetricKey,
  createTimezoneResolver,
  dataRouteTable,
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

describe('cursors', () => {
  it('round-trip list keys with their JSON types', () => {
    const raw = encodeListCursor('daily-metrics', 7, 'desc', ['2026-12-01', 'rhr', 5]);
    assert.deepEqual(decodeListCursor(raw, 'daily-metrics', 'desc', 3), {
      epoch: 7,
      keys: ['2026-12-01', 'rhr', 5],
    });
  });

  it('refuse another resource, order, key count or garbage', () => {
    const raw = encodeListCursor('daily-metrics', 7, 'desc', ['a', 1]);
    assert.throws(() => decodeListCursor(raw, 'weekly-metrics', 'desc', 2), /invalid cursor/);
    assert.throws(() => decodeListCursor(raw, 'daily-metrics', 'asc', 2), /other sort order/);
    assert.throws(() => decodeListCursor(raw, 'daily-metrics', 'desc', 3), /invalid cursor/);
    assert.throws(() => decodeListCursor('%%%', 'daily-metrics', 'desc', 2), /invalid cursor/);
    assert.throws(() => decodeFeedCursor(raw), /invalid cursor/);
  });

  it('round-trip the feed position', () => {
    assert.deepEqual(decodeFeedCursor(encodeFeedCursor(3, 42)), { epoch: 3, seq: 42 });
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
    assert.equal(inferValueType('load_score'), 'score');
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
    const paths = Object.keys(doc.paths);
    assert.equal(paths.length, dataRouteTable().length + 1);
    const operationIds = Object.values(doc.paths).map(
      (p) => (p as { get: { operationId: string } }).get.operationId,
    );
    assert.equal(new Set(operationIds).size, operationIds.length);
    assert.equal(doc.servers[0]!.url, 'https://sync.example');
    assert.ok(paths.every((p) => !p.includes(':')));
    // Serializable: TypeBox's symbol keys are gone, no undefined left behind.
    assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc);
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
