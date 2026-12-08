import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { callMcp, obtainToken, startTestApp, type TestContext } from '../helpers.js';

/**
 * The weekly Assessment end to end: the app pushes `assessment_snapshots` and
 * `assessment_metrics` over `/v1/sync`, and both read paths answer them, the
 * MCP tool `list_assessments` with the metrics nested per week and the REST
 * resources `/v1/data/assessments` and `/v1/data/assessment-metrics`.
 */

const WEEKS = ['2026-11-23', '2026-11-30', '2026-12-07'];
const ANCHORS = { mLow: 78, zLow: 64, pLow: 52, pHigh: null, zHigh: null, mHigh: null };

/** When a week was computed: Monday 03:00 UTC. */
const stamp = (week: string) => Date.parse(`${week}T03:00:00Z`);

const snapshot = (week: string, i: number) => ({
  id: week,
  updatedAt: 1000 + i,
  payloadVersion: 1,
  payload: {
    weekStartIsoDate: week,
    computedAtUtc: stamp(week),
    algoVersion: 1,
    referenceVersion: '2026-12-draft',
    daysOfData: 100 + 7 * i,
    longWindowDays: 98 + 7 * i,
    ageYears: 37,
    sex: 'male',
    score: 2 + i / 10,
    scoreShort: 2.5,
    scorePrev: 1.9,
    band: 'ahead',
    trendState: i === 0 ? null : 'improving',
    calibrating: i === 0 ? 1 : 0,
    bodyTier: 3,
  },
});

const metric = (metricKey: string, week: string, i: number) => ({
  id: `${metricKey}:${week}`,
  updatedAt: 1000 + i,
  payloadVersion: 1,
  payload: {
    weekStartIsoDate: week,
    metricKey,
    computedAtUtc: stamp(week),
    domain: metricKey === 'rhr' ? 'fitness' : 'activity',
    direction: metricKey === 'rhr' ? 'lower' : 'higher',
    rawLong: 55,
    rawShort: 54,
    rawPrev: 56,
    ratingLong: 2.1,
    ratingShort: 2.4,
    ratingPrev: 1.8,
    coverageLong: 0.9,
    coverageShort: 0.95,
    method: null,
    confidence: 1,
    weight: 0.08,
    anchors: ANCHORS,
    source: 'Reference draft',
  },
});

async function push(ctx: TestContext, collection: string, records: unknown[]) {
  const res = await fetch(`${ctx.url}/v1/sync/${collection}/batch`, {
    method: 'POST',
    headers: [
      ['content-type', 'application/json'],
      ['authorization', `Bearer ${ctx.env.writeSecret}`],
    ],
    body: JSON.stringify({ rows: records }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const body = (await res.json()) as { stored: string[] };
  assert.equal(body.stored.length, records.length);
}

async function rest(ctx: TestContext, path: string): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${ctx.url}${path}`, {
    headers: { authorization: `Bearer ${ctx.env.readSecret}` },
  });
  const body = (await res.json()) as { data: Record<string, unknown>[] };
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.data;
}

describe('Assessment collections over sync, MCP and REST', () => {
  let ctx: TestContext;
  let token: string;

  before(async () => {
    ctx = await startTestApp();
    const issued = await obtainToken(ctx.url, ctx.env.mcp!.clientId, ctx.env.readSecret);
    assert.equal(issued.status, 200);
    token = issued.body.access_token as string;
    await push(ctx, 'assessment_snapshots', WEEKS.map(snapshot));
    await push(
      ctx,
      'assessment_metrics',
      WEEKS.flatMap((w, i) => [metric('rhr', w, i), metric('steps', w, i)]),
    );
  });

  after(async () => {
    await ctx.close();
  });

  async function call(args: Record<string, unknown>) {
    const { status, body } = await callMcp(ctx.url, token, 'tools/call', {
      name: 'list_assessments',
      arguments: args,
    });
    assert.equal(status, 200);
    return body;
  }

  async function tool(args: Record<string, unknown>) {
    const body = await call(args);
    const result = body.result as {
      isError?: boolean;
      structuredContent?: { rows: Record<string, unknown>[] };
    };
    assert.ok(result, JSON.stringify(body));
    return result;
  }

  it('list_assessments carries the description the Zyke Cloud copy repeats verbatim', async () => {
    const { body } = await callMcp(ctx.url, token, 'tools/list');
    const { tools } = body.result as { tools: { name: string; description: string }[] };
    assert.equal(
      tools.find((t) => t.name === 'list_assessments')?.description,
      "List weekly Assessment snapshots. The Assessment rates habits and fitness markers against reference values for the user's age and sex on a scale from -5.0 to +5.0 (0 meets the reference, positive is rated more favourably than the reference, negative less favourably), with a trend over the last 4 weeks and per-metric ratings. One row per Monday (weekStartIsoDate), newest first. Filter with from/to (YYYY-MM-DD, inclusive). Each week nests its per-metric rows unless includeMetrics is false; metric limits them to the given metric keys (it filters the nested rows, never the snapshots), and includeReferences adds each metric's reference anchors and their source. limit is 26 by default, at most 52 with the metrics nested and 200 without. It is not a biological age, a health status or a risk; never present it or its per-metric ratings as one.",
    );
  });

  it('answers without instructions or preferences when no profile is synced (the description carries the limit)', async () => {
    // No user_profile is pushed here, so there is no preference guidance: the
    // limit reaches the client through the tool description alone.
    const init = await callMcp(ctx.url, token, 'initialize');
    assert.equal(init.status, 200);
    assert.equal('instructions' in (init.body.result as Record<string, unknown>), false);
    const result = (await tool({})) as {
      content: { type: string; text: string }[];
      structuredContent: Record<string, unknown>;
    };
    assert.equal(result.content.length, 1);
    assert.equal('userPreferences' in result.structuredContent, false);
  });

  it('list_assessments answers newest first with the metrics nested', async () => {
    const result = await tool({});
    assert.notEqual(result.isError, true);
    const rows = result.structuredContent!.rows;
    assert.deepEqual(
      rows.map((r) => r.weekStartIsoDate),
      [...WEEKS].reverse(),
    );
    assert.equal(rows[0]!.score, 2.2);
    assert.equal(rows[0]!.calibrating, false);
    assert.equal(rows[2]!.calibrating, true);
    assert.equal(rows[2]!.trendState, null);
    const metrics = rows[0]!.metrics as Record<string, unknown>[];
    assert.deepEqual(
      metrics.map((m) => m.metricKey),
      ['rhr', 'steps'],
    );
    assert.equal('anchors' in metrics[0]!, false);
    assert.equal('source' in metrics[0]!, false);
  });

  it('list_assessments adds the references on request and filters the metrics', async () => {
    const result = await tool({ includeReferences: true, metric: ['rhr'] });
    const metrics = result.structuredContent!.rows[0]!.metrics as Record<string, unknown>[];
    assert.deepEqual(
      metrics.map((m) => m.metricKey),
      ['rhr'],
    );
    assert.deepEqual(metrics[0]!.anchors, ANCHORS);
    assert.equal(metrics[0]!.source, 'Reference draft');
  });

  it('list_assessments filters by week and can leave the metrics out', async () => {
    const result = await tool({ from: '2026-11-30', to: '2026-11-30', includeMetrics: false });
    const rows = result.structuredContent!.rows;
    assert.deepEqual(
      rows.map((r) => r.id),
      ['2026-11-30'],
    );
    assert.equal('metrics' in rows[0]!, false);
    assert.equal((await tool({ limit: 1 })).structuredContent!.rows.length, 1);
  });

  it('list_assessments rejects a malformed date, a limit over 200, an empty metric list and unknown arguments', async () => {
    for (const args of [{ from: '30.11.2026' }, { limit: 201 }, { weeks: 4 }, { metric: [] }]) {
      const body = await call(args);
      assert.equal((body.error as { code: number }).code, -32602, JSON.stringify(args));
    }
  });

  it('never pairs a recomputed snapshot with the metrics of the earlier run', async () => {
    const week = '2026-12-07';
    const rerun = stamp(week) + 3_600_000;
    // The recompute's snapshot syncs; its metrics are interrupted before they do.
    const fresh = snapshot(week, 2);
    await push(ctx, 'assessment_snapshots', [
      {
        ...fresh,
        updatedAt: 5000,
        payload: { ...fresh.payload, computedAtUtc: rerun, score: 3.1 },
      },
    ]);
    const interrupted = (await tool({ from: week })).structuredContent!.rows;
    assert.equal(interrupted[0]!.score, 3.1);
    assert.deepEqual(interrupted[0]!.metrics, []);
    // REST still answers the stored rows, stamped with the earlier run.
    const raw = await rest(ctx, `/v1/data/assessment-metrics?from=${week}`);
    assert.deepEqual(
      raw.map((r) => r.computedAtUtc),
      [stamp(week), stamp(week)],
    );

    // Half of the metrics arrive: only those are nested.
    const rhr = metric('rhr', week, 2);
    await push(ctx, 'assessment_metrics', [
      { ...rhr, updatedAt: 5000, payload: { ...rhr.payload, computedAtUtc: rerun } },
    ]);
    const partial = (await tool({ from: week })).structuredContent!.rows;
    assert.deepEqual(
      (partial[0]!.metrics as Record<string, unknown>[]).map((m) => m.metricKey),
      ['rhr'],
    );

    // The rest arrive and the week is whole again.
    const steps = metric('steps', week, 2);
    await push(ctx, 'assessment_metrics', [
      { ...steps, updatedAt: 5000, payload: { ...steps.payload, computedAtUtc: rerun } },
    ]);
    const whole = (await tool({ from: week })).structuredContent!.rows;
    assert.deepEqual(
      (whole[0]!.metrics as Record<string, unknown>[]).map((m) => m.metricKey),
      ['rhr', 'steps'],
    );
  });

  it('serves both collections on the REST data API', async () => {
    const snapshots = await rest(ctx, '/v1/data/assessments?from=2026-11-30');
    assert.deepEqual(
      snapshots.map((r) => r.id),
      ['2026-12-07', '2026-11-30'],
    );
    assert.equal(snapshots[1]!.calibrating, false);
    const metrics = await rest(ctx, '/v1/data/assessment-metrics?metric=steps&order=asc');
    assert.deepEqual(
      metrics.map((r) => r.id),
      WEEKS.map((w) => `steps:${w}`),
    );
    const collections = await rest(ctx, '/v1/data/collections');
    assert.equal(collections.find((c) => c.name === 'assessment_snapshots')?.count, 3);
    assert.equal(collections.find((c) => c.name === 'assessment_metrics')?.count, 6);
  });
});
