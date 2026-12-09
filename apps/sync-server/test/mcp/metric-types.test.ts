import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { inferValueType } from '../../src/mcp/metric-types.js';

describe('inferValueType', () => {
  it('infers seconds from _s suffix', () => {
    assert.equal(inferValueType('sleep_optimum_s'), 'seconds');
    assert.equal(inferValueType('restorative_s'), 'seconds');
  });

  it('infers milliseconds from _ms suffix', () => {
    assert.equal(inferValueType('reaction_ms'), 'milliseconds');
  });

  it('infers minutes from _min and _minutes suffixes', () => {
    assert.equal(inferValueType('sleep_min'), 'minutes');
    assert.equal(inferValueType('sleep_minutes'), 'minutes');
  });

  it('infers bpm', () => {
    assert.equal(inferValueType('resting_bpm'), 'bpm');
  });

  it('infers percent', () => {
    assert.equal(inferValueType('battery_pct'), 'percent');
    assert.equal(inferValueType('battery_percent'), 'percent');
  });

  it('infers ratio, score, count, kcal', () => {
    assert.equal(inferValueType('rmssd_ratio'), 'ratio');
    assert.equal(inferValueType('readiness_score'), 'score');
    assert.equal(inferValueType('steps_count'), 'count');
    assert.equal(inferValueType('burn_kcal'), 'kcal');
  });

  it('puts the composite scores and their baselines on the 0.0 to 10.0 scale', () => {
    assert.equal(inferValueType('ready_score'), 'score_0_10');
    assert.equal(inferValueType('sleep_score_30d'), 'score_0_10');
    assert.equal(inferValueType('body_load_score'), 'score_0_10');
    assert.equal(inferValueType('load_target'), 'score_0_10');
  });

  it('overrides win over suffix', () => {
    assert.equal(inferValueType('steps'), 'count');
    assert.equal(inferValueType('vo2_max'), 'score');
    assert.equal(inferValueType('weight'), 'kilograms');
    assert.equal(inferValueType('sleep_efficiency'), 'ratio');
  });

  it('returns unknown for unrecognized keys', () => {
    assert.equal(inferValueType('foo_bar'), 'unknown');
    assert.equal(inferValueType('anything_else'), 'unknown');
  });

  it('longer suffixes win over shorter (_minutes before _min, _ms before _s)', () => {
    assert.equal(inferValueType('a_minutes'), 'minutes');
    assert.equal(inferValueType('a_ms'), 'milliseconds');
  });
});
