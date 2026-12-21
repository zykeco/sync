import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COLLECTIONS, isCollection } from '../src/collections.js';

describe('COLLECTIONS', () => {
  it('lists every collection the apps push, once', () => {
    assert.deepEqual([...COLLECTIONS].sort(), [
      'activities',
      'assessment_metrics',
      'assessment_snapshots',
      'body_state_events',
      'daily_metrics',
      'daily_stress_burden',
      'heart_rate_minute',
      'hr_zone_history',
      'instant_metrics',
      'log_entries',
      'log_types',
      'sleep_sessions',
      'spo2_readings',
      'user_profile',
      'user_timezones',
      'vo2max_calibrations',
      'weekly_metrics',
    ]);
  });

  it('isCollection accepts known names only', () => {
    assert.equal(isCollection('vo2max_calibrations'), true);
    assert.equal(isCollection('assessment_snapshots'), true);
    assert.equal(isCollection('assessment_metrics'), true);
    assert.equal(isCollection('daily_metric'), false);
    assert.equal(isCollection('__proto__'), false);
  });
});
