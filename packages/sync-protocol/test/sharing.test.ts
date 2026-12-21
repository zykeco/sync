import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COLLECTIONS } from '../src/collections.js';
import {
  FULL_ACCESS,
  SHARE_EVERYTHING,
  SHARING_RULES,
  accessOfGroups,
  accessOfManifest,
  applySharing,
  collectionsTouchingGroup,
  groupOfRecord,
  intersectAccess,
  intersectManifests,
  metricKeyGroup,
  readSharing,
  readSharingPolicy,
  sharedGroups,
  sharingRulesJson,
  widens,
} from '../src/sharing.js';

describe('readSharing', () => {
  it('reads all and custom, drops unknown and duplicate groups and basics', () => {
    assert.deepEqual(readSharing({ v: 1, mode: 'all' }), SHARE_EVERYTHING);
    assert.deepEqual(
      readSharing({ v: 1, mode: 'custom', groups: ['stress', 'sleep', 'nope', 'sleep', 'basics'] }),
      {
        v: 1,
        mode: 'custom',
        groups: ['sleep', 'stress'],
      },
    );
  });

  it('answers null for anything else', () => {
    for (const bad of [
      null,
      1,
      'all',
      [],
      { v: 2, mode: 'all' },
      { v: 1, mode: 'custom' },
      { v: 1, mode: 'x' },
    ]) {
      assert.equal(readSharing(bad), null);
    }
  });

  it('reads a policy', () => {
    assert.deepEqual(readSharingPolicy({ manifest: { v: 1, mode: 'all' }, revision: 3 }), {
      manifest: SHARE_EVERYTHING,
      revision: 3,
    });
    assert.equal(readSharingPolicy({ manifest: { v: 1, mode: 'all' }, revision: -1 }), null);
  });
});

describe('manifests', () => {
  const sleepOnly = { v: 1, mode: 'custom', groups: ['sleep'] } as const;
  const sleepStress = { v: 1, mode: 'custom', groups: ['sleep', 'stress'] } as const;

  it('always shares basics', () => {
    assert.deepEqual(sharedGroups(sleepOnly), ['basics', 'sleep']);
  });

  it('intersects and detects widening', () => {
    assert.deepEqual(intersectManifests(SHARE_EVERYTHING, sleepOnly), sleepOnly);
    assert.deepEqual(
      intersectManifests(sleepStress, { v: 1, mode: 'custom', groups: ['stress', 'body'] }),
      {
        v: 1,
        mode: 'custom',
        groups: ['stress'],
      },
    );
    assert.equal(widens(sleepOnly, sleepStress), true);
    assert.equal(widens(sleepStress, sleepOnly), false);
    assert.equal(widens(sleepOnly, SHARE_EVERYTHING), true);
    assert.equal(widens(SHARE_EVERYTHING, sleepOnly), false);
  });
});

describe('rules', () => {
  it('has a rule for every collection', () => {
    assert.deepEqual(Object.keys(SHARING_RULES.collections).sort(), [...COLLECTIONS].sort());
  });

  it('maps metric keys, baselines included', () => {
    assert.equal(metricKeyGroup('ready_score'), 'scores');
    assert.equal(metricKeyGroup('ready_score_7d'), 'scores');
    assert.equal(metricKeyGroup('load_ratio'), 'scores');
    assert.equal(metricKeyGroup('body_load_score_7d'), 'scores');
    assert.equal(metricKeyGroup('sleep_score_30d'), 'scores');
    assert.equal(metricKeyGroup('sleep_stress'), 'stress');
    assert.equal(metricKeyGroup('sleep_deficit_s_90d'), 'sleep');
    assert.equal(metricKeyGroup('stress_mean'), 'stress');
    assert.equal(metricKeyGroup('hrv_rmssd_7d'), 'heart');
    assert.equal(metricKeyGroup('hr_zone_3_time'), 'activity');
    assert.equal(metricKeyGroup('mood'), 'logs');
    assert.equal(metricKeyGroup('something_new'), null);
  });

  it('finds the group of a record from its payload or its id', () => {
    assert.equal(
      groupOfRecord('daily_metrics', 'x:2026-12-01', { metricKey: 'steps' }),
      'activity',
    );
    assert.equal(groupOfRecord('daily_metrics', 'stress_peak:2026-12-01', undefined), 'stress');
    assert.equal(groupOfRecord('daily_metrics', 42, undefined), null);
    assert.equal(groupOfRecord('sleep_sessions', 'id', {}), 'sleep');
    assert.equal(groupOfRecord('unknown', 'id', {}), null);
  });

  it('lists the collections a group touches', () => {
    assert.deepEqual(collectionsTouchingGroup('stress').sort(), [
      'daily_metrics',
      'daily_stress_burden',
      'sleep_sessions',
      'weekly_metrics',
    ]);
    assert.ok(collectionsTouchingGroup('heart_rate_minute').includes('activities'));
  });

  it('serialises to JSON that parses back to the same rules', () => {
    assert.deepEqual(JSON.parse(sharingRulesJson()), SHARING_RULES);
  });
});

describe('applySharing', () => {
  const session = {
    payload: {
      isoDate: '2026-12-01',
      totalSleepS: 25_000,
      sleepMeanStress: 31,
      sleepStressBurden: 4,
      sleepScore: 81,
    },
  };

  it('passes everything with full access, by identity', () => {
    assert.equal(applySharing('sleep_sessions', 's1', session, FULL_ACCESS), session);
  });

  it('strips embedded fields of withheld groups', () => {
    const out = applySharing('sleep_sessions', 's1', session, accessOfGroups(['sleep', 'scores']));
    assert.deepEqual(out?.payload, {
      ...session.payload,
      sleepMeanStress: null,
      sleepStressBurden: null,
    });
    assert.equal(session.payload.sleepMeanStress, 31, 'input untouched');
  });

  it('drops a record of a withheld group, and unknown metric keys under partial access', () => {
    assert.equal(applySharing('sleep_sessions', 's1', session, accessOfGroups(['stress'])), null);
    assert.equal(
      applySharing(
        'daily_metrics',
        'x:2026-12-01',
        { payload: { metricKey: 'x' } },
        accessOfGroups(['heart']),
      ),
      null,
    );
    assert.notEqual(
      applySharing('daily_metrics', 'x:2026-12-01', { payload: { metricKey: 'x' } }, FULL_ACCESS),
      null,
    );
  });

  it('clears the attachment of a withheld group', () => {
    const activity = { payload: { loadScore: 70, type: 'run' }, attachment: { heartRate: [] } };
    const out = applySharing('activities', 'a1', activity, accessOfGroups(['activity', 'scores']));
    assert.equal(out?.attachment, null);
    assert.equal((out?.payload as { loadScore: number }).loadScore, 70);
  });

  it('combines a manifest and a reader scope', () => {
    const access = intersectAccess(
      accessOfManifest({ v: 1, mode: 'custom', groups: ['sleep', 'stress'] }),
      accessOfGroups(['sleep', 'heart']),
    );
    assert.equal(access.all, false);
    assert.deepEqual([...(access as { groups: Set<string> }).groups].sort(), ['basics', 'sleep']);
  });
});
