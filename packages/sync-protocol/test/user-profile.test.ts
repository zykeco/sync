import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  EMPTY_USER_PREFERENCES,
  SCORE_SCALE_NOTE,
  hasUserPreferences,
  hidesReadyScore,
  readUserPreferences,
  renderPreferenceInstructions,
  isReadyScoreMetricKey,
  withoutHiddenScores,
} from '../src/schemas/user-profile.js';

/** A profile payload as mobile pushes it once preferences exist. */
const fullPayload = {
  name: 'Ada',
  birthDate: '1990-01-01',
  prefMeasurement: 'imperial',
  prefEnergy: 'default',
  prefDuration: 'default',
  prefClock: 'default',
  unitsMeasurement: 'imperial',
  unitsEnergy: 'kcal',
  unitsDuration: 'unit',
  unitsClock: '12h',
  weekStartsOn: 'sunday',
  scoreDisplayMode: 'hide',
  language: 'de',
  regionLocale: 'en-GB',
  pinnedMetrics: '["rhr","steps"]',
};

describe('readUserPreferences', () => {
  it('narrows a full payload', () => {
    const prefs = readUserPreferences(fullPayload);
    assert.deepEqual(prefs.units, {
      measurement: 'imperial',
      energy: 'kcal',
      duration: 'unit',
      clock: '12h',
    });
    assert.deepEqual(prefs.rawUnits, {
      measurement: 'imperial',
      energy: 'default',
      duration: 'default',
      clock: 'default',
    });
    assert.equal(prefs.weekStartsOn, 'sunday');
    assert.equal(prefs.scoreDisplayMode, 'hide');
    assert.equal(prefs.language, 'de');
    assert.equal(prefs.regionLocale, 'en-GB');
    assert.deepEqual(prefs.pinnedMetrics, ['rhr', 'steps']);
  });

  it('ignores unknown and profile-only keys', () => {
    const prefs = readUserPreferences({ ...fullPayload, somethingNew: 'x', hrZone1: 120 });
    assert.equal(prefs.units.measurement, 'imperial');
  });

  // A legacy profile is the long-tail case: mobile ships over weeks, so a server
  // reads pre-preferences payloads for a long time. Nothing may be invented.
  it('narrows a legacy (pre-preferences) profile to all-null', () => {
    const prefs = readUserPreferences({ name: 'Ada', birthDate: '1990-01-01', hrZone1: 120 });
    assert.deepEqual(prefs, EMPTY_USER_PREFERENCES);
    assert.equal(hasUserPreferences(prefs), false);
  });

  it('drops wrong-typed and out-of-range values rather than throwing', () => {
    const prefs = readUserPreferences({
      unitsMeasurement: 'furlongs',
      unitsEnergy: 42,
      scoreDisplayMode: null,
      weekStartsOn: 'tuesday',
      language: '',
      pinnedMetrics: 'not json',
    });
    assert.deepEqual(prefs, EMPTY_USER_PREFERENCES);
  });

  it('returns empty preferences for a non-object payload', () => {
    assert.deepEqual(readUserPreferences(null), EMPTY_USER_PREFERENCES);
    assert.deepEqual(readUserPreferences('nope'), EMPTY_USER_PREFERENCES);
    assert.deepEqual(readUserPreferences([1, 2]), EMPTY_USER_PREFERENCES);
  });

  it('keeps only the string entries of pinnedMetrics', () => {
    const prefs = readUserPreferences({ pinnedMetrics: '["rhr",7,null,"steps"]' });
    assert.deepEqual(prefs.pinnedMetrics, ['rhr', 'steps']);
  });

  it('does not count pinnedMetrics alone as synced preferences', () => {
    // It predates the feature, so a profile carrying only pins has expressed
    // no display preference.
    assert.equal(hasUserPreferences(readUserPreferences({ pinnedMetrics: '["rhr"]' })), false);
  });
});

describe('hidesReadyScore', () => {
  it('is true only for hide', () => {
    assert.equal(hidesReadyScore(readUserPreferences({ scoreDisplayMode: 'hide' })), true);
    assert.equal(hidesReadyScore(readUserPreferences({ scoreDisplayMode: 'wording' })), false);
    assert.equal(hidesReadyScore(readUserPreferences({ scoreDisplayMode: 'numbers' })), false);
    assert.equal(hidesReadyScore(EMPTY_USER_PREFERENCES), false);
  });
});

describe('isReadyScoreMetricKey', () => {
  it('matches the score and every key in its family, nothing else', () => {
    assert.equal(isReadyScoreMetricKey('ready_score'), true);
    assert.equal(isReadyScoreMetricKey('ready_score_7d'), true);
    assert.equal(isReadyScoreMetricKey('ready_score_calc_version'), true);
    assert.equal(isReadyScoreMetricKey('ready_scoreboard'), false);
    assert.equal(isReadyScoreMetricKey('sleep_score'), false);
    assert.equal(isReadyScoreMetricKey(undefined), false);
  });
});

describe('withoutHiddenScores', () => {
  const rows = [
    { id: 1, metricKey: 'ready_score', value: 67 },
    { id: 2, metricKey: 'steps', value: 8000 },
  ];

  it('drops ready_score rows under hide', () => {
    const out = withoutHiddenScores({ rows }, readUserPreferences({ scoreDisplayMode: 'hide' }));
    assert.deepEqual(out, { rows: [{ id: 2, metricKey: 'steps', value: 8000 }] });
  });

  it('drops the score baselines and its calculation marker under hide', () => {
    const family = [
      { id: 'ready_score_7d:2026-12-01', metricKey: 'ready_score_7d', value: 64 },
      { id: 'ready_score_30d:2026-12-01', metricKey: 'ready_score_30d', value: 62 },
      { id: 'ready_score_90d:2026-12-01', metricKey: 'ready_score_90d', value: 61 },
      {
        id: 'ready_score_calc_version:2026-12-01',
        metricKey: 'ready_score_calc_version',
        value: 2,
      },
      { id: 'ready_scoreboard:2026-12-01', metricKey: 'ready_scoreboard', value: 1 },
    ];
    const out = withoutHiddenScores(
      { rows: family },
      readUserPreferences({ scoreDisplayMode: 'hide' }),
    );
    assert.deepEqual(out, { rows: [family[4]] });
  });

  it('preserves sibling keys on the result', () => {
    const out = withoutHiddenScores(
      { rows, nextCursor: 99 },
      readUserPreferences({ scoreDisplayMode: 'hide' }),
    );
    assert.equal((out as { nextCursor: number }).nextCursor, 99);
  });

  // `wording` still shows the score, just as a band word — and naming the band
  // needs the number, so nothing may be withheld.
  it('leaves rows untouched under wording, numbers, and unsynced', () => {
    for (const prefs of [
      readUserPreferences({ scoreDisplayMode: 'wording' }),
      readUserPreferences({ scoreDisplayMode: 'numbers' }),
      EMPTY_USER_PREFERENCES,
    ]) {
      assert.deepEqual(withoutHiddenScores({ rows }, prefs), { rows });
    }
  });

  it('returns non-row results unchanged', () => {
    const hide = readUserPreferences({ scoreDisplayMode: 'hide' });
    const profile = { profile: { id: 1, name: 'Ada' } };
    assert.equal(withoutHiddenScores(profile, hide), profile);
    assert.equal(withoutHiddenScores(null, hide), null);
  });

  it('returns the same object when nothing was dropped', () => {
    const hide = readUserPreferences({ scoreDisplayMode: 'hide' });
    const clean = { rows: [{ id: 2, metricKey: 'steps' }] };
    assert.equal(withoutHiddenScores(clean, hide), clean);
  });
});

describe('renderPreferenceInstructions', () => {
  it('is empty when nothing has been synced', () => {
    assert.equal(renderPreferenceInstructions(EMPTY_USER_PREFERENCES), '');
  });

  it('covers every field of a full payload', () => {
    const text = renderPreferenceInstructions(readUserPreferences(fullPayload));
    assert.match(text, /Convert distances to miles/);
    assert.match(text, /12-hour clock/);
    assert.match(text, /"de"/);
    assert.match(text, /Weeks start on sunday/);
    assert.match(text, /rhr, steps/);
  });

  it('omits lines for fields that were never synced', () => {
    const text = renderPreferenceInstructions(readUserPreferences({ scoreDisplayMode: 'numbers' }));
    assert.doesNotMatch(text, /metres|miles/);
    assert.doesNotMatch(text, /clock/);
    assert.doesNotMatch(text, /Weeks start/);
    assert.match(text, /divide it by 10 and give one decimal/);
  });

  it('names exactly the stored-at-ten-times scores, and only for numbers', () => {
    for (const key of [
      'ready_score',
      'load_score',
      'load_target',
      'load_cardio',
      'load_movement',
      'load_from_activities',
      'sleepScore',
      'loadScore',
      'cardioLoad',
      'movementLoad',
    ]) {
      assert.ok(SCORE_SCALE_NOTE.includes(`\`${key}\``), key);
    }
    // Other Load metrics (a count, a ratio, a status) pass through the mirror unscaled.
    assert.doesNotMatch(SCORE_SCALE_NOTE, /load_activity_count|load_ratio|load_status/);
    assert.match(
      SCORE_SCALE_NOTE,
      /every other value is as stored, other `load_\*` metrics included/,
    );
    // Daily Sleep is uploaded on the app scale; only the sleep session's `sleepScore` is stored at ten times.
    assert.match(
      SCORE_SCALE_NOTE,
      /the daily metric `sleep_score`, which is already on the app scale/,
    );
    const scaledList = SCORE_SCALE_NOTE.slice(0, SCORE_SCALE_NOTE.indexOf('every other value'));
    assert.doesNotMatch(scaledList, /`sleep_score`/);
    assert.match(SCORE_SCALE_NOTE, /When one of these is given as a number/);
  });

  it('distinguishes the three score modes', () => {
    const render = (mode: string) =>
      renderPreferenceInstructions(readUserPreferences({ scoreDisplayMode: mode }));

    assert.match(render('numbers'), /divide it by 10 and give one decimal/);

    // `wording` suppresses numbers for all three scores but hides nothing.
    const wording = render('wording');
    assert.match(wording, /never the numeric value/);
    assert.doesNotMatch(wording, /hidden the Ready Score/);

    // `hide` additionally withholds Ready entirely.
    const hide = render('hide');
    assert.match(hide, /Never state, imply or refer to a Ready Score/);
    assert.match(hide, /Sleep and Load remain available/);
  });

  it('adds an Assessment line that follows the score mode', () => {
    const render = (mode: string) =>
      renderPreferenceInstructions(readUserPreferences({ scoreDisplayMode: mode }));

    assert.match(render('numbers'), /Assessment .* signed value with one decimal/);
    assert.match(render('wording'), /Assessment with its band word/);
    // Hiding the Ready Score never withholds the Assessment.
    assert.match(render('hide'), /Assessment with its band word/);
    for (const mode of ['numbers', 'wording', 'hide']) {
      assert.match(render(mode), /Never turn it into an age result or a risk statement/);
    }
    assert.doesNotMatch(
      renderPreferenceInstructions(readUserPreferences({ language: 'en' })),
      /Assessment/,
    );
  });
});
