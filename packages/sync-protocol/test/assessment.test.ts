import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ASSESSMENT_BANDS,
  ASSESSMENT_TRENDS,
  assessmentMetricRecordId,
  metricBelongsToSnapshot,
  joinOr,
  parseAssessmentAnchors,
  readAssessmentMetric,
  readAssessmentSnapshot,
} from '../src/index.js';

const SNAPSHOT = {
  weekStartIsoDate: '2026-12-07',
  computedAtUtc: 1_796_600_000_000,
  algoVersion: 1,
  referenceVersion: '2026-12-draft',
  daysOfData: 120,
  longWindowDays: 119,
  ageYears: 37.4,
  sex: 'male',
  score: 2.43,
  scoreShort: 2.1,
  scorePrev: 2.6,
  band: 'ahead',
  trendState: 'steady',
  calibrating: 0,
  bodyTier: 3,
  futureField: 'kept by the payload, ignored by the reader',
};

const METRIC = {
  weekStartIsoDate: '2026-12-07',
  metricKey: 'sleep_duration',
  computedAtUtc: 1_796_600_000_000,
  domain: 'sleep',
  direction: 'band',
  rawLong: 7.4,
  rawShort: 7.1,
  rawPrev: 7.5,
  ratingLong: 1.8,
  ratingShort: 0.5,
  ratingPrev: 2.4,
  coverageLong: 0.92,
  coverageShort: 0.86,
  method: null,
  confidence: 1,
  weight: 0.09,
  anchors: { mLow: 5, zLow: 7, pLow: 8, pHigh: 9, zHigh: 10, mHigh: 11 },
  source: 'Watson 2015; Hirshkowitz 2015',
};

describe('readAssessmentSnapshot', () => {
  it('narrows a full payload', () => {
    const read = readAssessmentSnapshot(SNAPSHOT);
    assert.ok(read);
    assert.equal(read.weekStartIsoDate, '2026-12-07');
    assert.equal(read.algoVersion, '1');
    assert.equal(read.score, 2.43);
    assert.equal(read.calibrating, false);
    assert.equal(read.trendState, 'steady');
    assert.equal(read.bodyTier, 3);
    assert.equal(Object.hasOwn(read, 'futureField'), false);
  });

  it('keeps null scores and a null trend as null', () => {
    const read = readAssessmentSnapshot({
      weekStartIsoDate: '2026-12-07',
      score: null,
      trendState: null,
      calibrating: true,
    });
    assert.equal(read?.score, null);
    assert.equal(read?.trendState, null);
    assert.equal(read?.calibrating, true);
  });

  it('rejects a payload without a valid week', () => {
    assert.equal(readAssessmentSnapshot({ score: 1 }), null);
    assert.equal(readAssessmentSnapshot({ weekStartIsoDate: '7 Dec 2026' }), null);
    assert.equal(readAssessmentSnapshot(null), null);
    assert.equal(readAssessmentSnapshot([SNAPSHOT]), null);
  });

  it('drops a value of the wrong type instead of passing it on', () => {
    const read = readAssessmentSnapshot({ weekStartIsoDate: '2026-12-07', score: '2.4' });
    assert.equal(read?.score, null);
  });
});

describe('readAssessmentMetric', () => {
  it('narrows a full payload with its anchors', () => {
    const read = readAssessmentMetric(METRIC);
    assert.ok(read);
    assert.equal(read.metricKey, 'sleep_duration');
    assert.equal(read.method, null);
    assert.deepEqual(read.anchors, { mLow: 5, zLow: 7, pLow: 8, pHigh: 9, zHigh: 10, mHigh: 11 });
  });

  it('reads anchors sent as a JSON string, and a broken string as null', () => {
    const asText = readAssessmentMetric({ ...METRIC, anchors: JSON.stringify(METRIC.anchors) });
    assert.deepEqual(asText?.anchors, METRIC.anchors);
    assert.equal(readAssessmentMetric({ ...METRIC, anchors: '{nope' })?.anchors, null);
  });

  it('leaves the high side null for a one-sided metric', () => {
    const read = readAssessmentMetric({
      ...METRIC,
      metricKey: 'rhr',
      direction: 'lower',
      anchors: { mLow: 78, zLow: 64, pLow: 52, pHigh: 52, zHigh: null, mHigh: null },
    });
    assert.equal(read?.anchors?.zHigh, null);
    assert.equal(read?.anchors?.pHigh, 52);
  });

  it('rejects a payload without a week or a metric key', () => {
    assert.equal(readAssessmentMetric({ ...METRIC, metricKey: '' }), null);
    assert.equal(readAssessmentMetric({ ...METRIC, weekStartIsoDate: undefined }), null);
  });
});

describe('metricBelongsToSnapshot', () => {
  const snapshot = readAssessmentSnapshot(SNAPSHOT)!;
  const metric = readAssessmentMetric(METRIC)!;

  it('reads the computation stamp of a metric row', () => {
    assert.equal(metric.computedAtUtc, SNAPSHOT.computedAtUtc);
  });

  it('pairs a row with the snapshot of the same computation', () => {
    assert.equal(metricBelongsToSnapshot(metric, snapshot), true);
  });

  it('rejects a row of an earlier computation of the same week', () => {
    const newer = { ...snapshot, computedAtUtc: snapshot.computedAtUtc! + 60_000 };
    assert.equal(metricBelongsToSnapshot(metric, newer), false);
  });

  it('rejects a row without a stamp, also against a snapshot without one', () => {
    const unstamped = readAssessmentMetric({ ...METRIC, computedAtUtc: undefined })!;
    assert.equal(unstamped.computedAtUtc, null);
    assert.equal(metricBelongsToSnapshot(unstamped, snapshot), false);
    assert.equal(metricBelongsToSnapshot(unstamped, { ...snapshot, computedAtUtc: null }), false);
  });

  it('rejects a row of another week with the same stamp', () => {
    const other = { ...metric, weekStartIsoDate: '2026-11-30' };
    assert.equal(metricBelongsToSnapshot(other, snapshot), false);
  });
});

describe('assessment constants', () => {
  it('builds the metric record id from key and week', () => {
    assert.equal(assessmentMetricRecordId('vo2max', '2026-12-07'), 'vo2max:2026-12-07');
  });

  it('lists the five bands and three trends', () => {
    assert.equal(ASSESSMENT_BANDS.length, 5);
    assert.deepEqual([...ASSESSMENT_TRENDS], ['improving', 'steady', 'declining']);
  });
});

describe('parseAssessmentAnchors', () => {
  it('reads an object as sent, JSON text of an object parsed, anything else as null', () => {
    const anchors = { mLow: 78, zLow: 64, pLow: 52, extra: 'kept' };
    assert.deepEqual(parseAssessmentAnchors(anchors), anchors);
    assert.deepEqual(parseAssessmentAnchors(JSON.stringify(anchors)), anchors);
    for (const value of ['{nope', '"anchors"', '[1,2]', '3', 3, [1], null, undefined]) {
      assert.equal(parseAssessmentAnchors(value), null, JSON.stringify(value));
    }
  });
});

describe('joinOr', () => {
  it('joins a vocabulary as "a, b or c"', () => {
    assert.equal(joinOr(['a', 'b', 'c']), 'a, b or c');
    assert.equal(joinOr(['a', 'b']), 'a or b');
    assert.equal(joinOr(['a']), 'a');
    assert.equal(joinOr([]), '');
  });
});
