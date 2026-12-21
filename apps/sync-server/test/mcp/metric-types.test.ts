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

  it('overrides win over suffix', () => {
    assert.equal(inferValueType('steps'), 'count');
    assert.equal(inferValueType('vo2_max'), 'score');
    assert.equal(inferValueType('weight'), 'kilograms');
    assert.equal(inferValueType('sleep_efficiency'), 'ratio');
  });

  it('reads every SpO2 key as percent, `_min` included', () => {
    for (const key of ['spo2', 'spo2_low', 'spo2_day_avg', 'spo2_day_min', 'spo2_day_max']) {
      assert.equal(inferValueType(key), 'percent');
    }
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
