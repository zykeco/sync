import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatHmsFromSeconds, formatTzIso } from '../../src/mcp/transforms.js';

describe('formatTzIso', () => {
  it('formats +02:00 offset', () => {
    // 2024-05-19T10:01:02Z + 2h = 2024-05-19T12:01:02+02:00
    const utc = Date.UTC(2024, 4, 19, 10, 1, 2);
    assert.equal(formatTzIso(utc, 120), '2024-05-19T12:01:02+02:00');
  });

  it('formats -08:00 offset', () => {
    const utc = Date.UTC(2024, 4, 19, 10, 0, 0);
    assert.equal(formatTzIso(utc, -480), '2024-05-19T02:00:00-08:00');
  });

  it('formats +00:00 offset', () => {
    const utc = Date.UTC(2024, 4, 19, 0, 0, 0);
    assert.equal(formatTzIso(utc, 0), '2024-05-19T00:00:00+00:00');
  });

  it('formats +05:30 offset (half-hour)', () => {
    const utc = Date.UTC(2024, 4, 19, 6, 30, 0);
    assert.equal(formatTzIso(utc, 330), '2024-05-19T12:00:00+05:30');
  });

  it('formats -09:30 offset (negative half-hour)', () => {
    const utc = Date.UTC(2024, 4, 19, 12, 0, 0);
    assert.equal(formatTzIso(utc, -570), '2024-05-19T02:30:00-09:30');
  });

  it('handles day rollover backward', () => {
    const utc = Date.UTC(2024, 4, 19, 1, 0, 0);
    assert.equal(formatTzIso(utc, -120), '2024-05-18T23:00:00-02:00');
  });

  it('throws on NaN input', () => {
    assert.throws(() => formatTzIso(NaN, 0));
    assert.throws(() => formatTzIso(0, NaN));
  });
});

describe('formatHmsFromSeconds', () => {
  it('formats sub-hour', () => {
    assert.equal(formatHmsFromSeconds(45), '00:00:45');
    assert.equal(formatHmsFromSeconds(125), '00:02:05');
  });

  it('formats over an hour', () => {
    assert.equal(formatHmsFromSeconds(3725), '01:02:05');
  });

  it('handles >24h durations without modulo', () => {
    assert.equal(formatHmsFromSeconds(90061), '25:01:01');
  });

  it('formats negative durations', () => {
    assert.equal(formatHmsFromSeconds(-3725), '-01:02:05');
  });

  it('zero', () => {
    assert.equal(formatHmsFromSeconds(0), '00:00:00');
  });

  it('floors fractional seconds', () => {
    assert.equal(formatHmsFromSeconds(125.9), '00:02:05');
  });

  it('throws on NaN', () => {
    assert.throws(() => formatHmsFromSeconds(NaN));
  });
});
