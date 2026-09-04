import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  EMPTY_LOG_DEFINITIONS,
  isUserLogDefinitionId,
  readLogDefinitions,
  readLogEntry,
  resolveLogDefinitionLabel,
} from '../src/schemas/daily-log.js';

/** One `log_entries` payload as mobile pushes it. */
const entryPayload = {
  definitionId: 'usr_m3k1',
  isoDate: '2026-09-01',
  recordedAt: 1_756_130_000_000,
  values: { dose: 50, taken: 'morning' },
  source: 'user',
  createdAt: 1_756_130_000_100,
  updatedAt: 1_756_130_000_100,
};

/**
 * A definition the user created. `fields` is a JSON string *inside* the
 * definitions column, and a field's label is the app's tagged label object.
 */
const userDefinition = {
  id: 'usr_m3k1',
  source: 'user',
  label: 'Sertralin 50 mg',
  category: 'medication',
  fields: JSON.stringify([
    {
      id: 'dose',
      kind: 'dose',
      label: { kind: 'text', text: 'Dosis' },
      required: true,
      unit: 'mg',
    },
  ]),
  affectsBaseline: 0,
  favoriteOrder: 0,
  archivedAt: null,
  createdAt: 1_756_000_000_000,
  updatedAt: 1_756_100_000_000,
};

/** A shipped catalog entry the user renamed: sparse, so every NULL means "inherit". */
const catalogOverride = {
  id: 'magnesium',
  source: 'catalog',
  label: 'Magnesium abends',
  category: null,
  fields: null,
  affectsBaseline: null,
  favoriteOrder: 1,
  archivedAt: null,
  createdAt: 1_756_000_000_000,
  updatedAt: 1_756_050_000_000,
};

/** The profile payload as it really arrives: both columns JSON strings. */
const profilePayload = {
  name: 'Ada',
  pinnedMetrics: '["rhr","steps"]',
  customLogDefinitions: JSON.stringify([userDefinition, catalogOverride]),
  favoriteLogDefinitions: '["usr_m3k1","magnesium"]',
};

describe('readLogEntry', () => {
  it('narrows a full payload', () => {
    assert.deepEqual(readLogEntry(entryPayload), {
      definitionId: 'usr_m3k1',
      isoDate: '2026-09-01',
      recordedAt: 1_756_130_000_000,
      values: { dose: 50, taken: 'morning' },
      source: 'user',
      createdAt: 1_756_130_000_100,
      updatedAt: 1_756_130_000_100,
    });
  });

  // The column is a JSON string on device; the app parses it before sending, so
  // both shapes have to read.
  it('accepts values as a JSON string', () => {
    const entry = readLogEntry({ ...entryPayload, values: '{"dose":400}' });
    assert.deepEqual(entry?.values, { dose: 400 });
  });

  it('keeps only number and string values', () => {
    const entry = readLogEntry({
      ...entryPayload,
      values: { dose: 400, note: 'x', missed: null, ok: true, nested: { a: 1 }, list: [1] },
    });
    assert.deepEqual(entry?.values, { dose: 400, note: 'x' });
  });

  // An entry with no readable values is still a real entry — a fieldless
  // definition is a plain checkbox — so these narrow to `{}`, never to null.
  it('narrows unusable values to an empty map', () => {
    for (const values of ['not json', '[1,2]', '"str"', '42', [], 7, null]) {
      assert.deepEqual(readLogEntry({ ...entryPayload, values })?.values, {});
    }
  });

  it('returns null without a usable definitionId', () => {
    const { definitionId: _drop, ...rest } = entryPayload;
    assert.equal(readLogEntry(rest), null);
    assert.equal(readLogEntry({ ...entryPayload, definitionId: '' }), null);
    assert.equal(readLogEntry({ ...entryPayload, definitionId: 42 }), null);
  });

  it('returns null without a usable isoDate', () => {
    const { isoDate: _drop, ...rest } = entryPayload;
    assert.equal(readLogEntry(rest), null);
    assert.equal(readLogEntry({ ...entryPayload, isoDate: '' }), null);
  });

  it('returns null for a non-object payload', () => {
    assert.equal(readLogEntry(null), null);
    assert.equal(readLogEntry('nope'), null);
    assert.equal(readLogEntry([entryPayload]), null);
  });

  it('narrows missing or wrong-typed scalars to null', () => {
    const { recordedAt: _drop, ...rest } = entryPayload;
    const entry = readLogEntry({ ...rest, source: '', createdAt: 'yesterday', updatedAt: null });
    assert.equal(entry?.recordedAt, null);
    assert.equal(entry?.source, null);
    assert.equal(entry?.createdAt, null);
    assert.equal(entry?.updatedAt, null);
  });
});

describe('isUserLogDefinitionId', () => {
  it('separates user-created ids from catalog slugs', () => {
    assert.equal(isUserLogDefinitionId('usr_x'), true);
    assert.equal(isUserLogDefinitionId('magnesium'), false);
  });
});

describe('readLogDefinitions', () => {
  it('narrows the projected profile columns', () => {
    const { definitions, favorites } = readLogDefinitions(profilePayload);
    assert.deepEqual(favorites, ['usr_m3k1', 'magnesium']);
    assert.equal(definitions.length, 2);

    assert.deepEqual(definitions[0], {
      id: 'usr_m3k1',
      source: 'user',
      label: 'Sertralin 50 mg',
      category: 'medication',
      fields: [{ id: 'dose', kind: 'dose', label: 'Dosis', unit: 'mg' }],
      affectsBaseline: false,
      favoriteOrder: 0,
      archivedAt: null,
      createdAt: 1_756_000_000_000,
      updatedAt: 1_756_100_000_000,
    });

    // The override is sparse: a NULL means "inherit from the catalog", so
    // `fields` stays null rather than becoming an empty field list.
    assert.deepEqual(definitions[1], {
      id: 'magnesium',
      source: 'catalog',
      label: 'Magnesium abends',
      category: null,
      fields: null,
      affectsBaseline: null,
      favoriteOrder: 1,
      archivedAt: null,
      createdAt: 1_756_000_000_000,
      updatedAt: 1_756_050_000_000,
    });
  });

  it('maps the integer affectsBaseline column onto a boolean', () => {
    const read = (affectsBaseline: unknown) =>
      readLogDefinitions({
        customLogDefinitions: JSON.stringify([{ id: 'a', affectsBaseline }]),
      }).definitions[0]?.affectsBaseline;

    assert.equal(read(1), true);
    assert.equal(read(0), false);
    assert.equal(read(null), null);
    assert.equal(read(true), true);
    assert.equal(read('yes'), null);
  });

  it('reads a field label from every shape it travels in', () => {
    const fields = JSON.stringify([
      { id: 'dose', kind: 'dose', label: { kind: 'text', text: 'Dosis' }, unit: 'mg' },
      // A catalog field's wording lives in the translations dictionary, so only
      // the key travels — descriptive enough to name the field.
      { id: 'count', kind: 'count', label: { kind: 'i18n', key: 'daily_log.fields.count' } },
      { id: 'flat', kind: 'select', labelKey: 'daily_log.fields.intensity' },
      { id: 'plain', kind: 'time', label: 'Uhrzeit' },
      { id: 'bare' },
      // No id resolves nothing, so it is dropped rather than kept unnamed.
      { kind: 'dose', label: 'orphan' },
    ]);
    const definition = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'usr_a', fields }]),
    }).definitions[0];

    assert.deepEqual(definition?.fields, [
      { id: 'dose', kind: 'dose', label: 'Dosis', unit: 'mg' },
      { id: 'count', kind: 'count', label: 'daily_log.fields.count', unit: null },
      { id: 'flat', kind: 'select', label: 'daily_log.fields.intensity', unit: null },
      { id: 'plain', kind: 'time', label: 'Uhrzeit', unit: null },
      { id: 'bare', kind: null, label: null, unit: null },
    ]);
  });

  it('narrows unparseable fields to null rather than to an empty list', () => {
    const read = (fields: unknown) =>
      readLogDefinitions({ customLogDefinitions: JSON.stringify([{ id: 'a', fields }]) })
        .definitions[0]?.fields;

    assert.equal(read(null), null);
    assert.equal(read('not json'), null);
    assert.equal(read('{"id":"dose"}'), null);
    assert.deepEqual(read('[]'), []);
  });

  it('keeps the favourites order and drops non-strings', () => {
    const { favorites } = readLogDefinitions({
      favoriteLogDefinitions: '["b",7,null,"a","",{"id":"c"}]',
    });
    assert.deepEqual(favorites, ['b', 'a']);
  });

  it('drops definition entries without a usable id', () => {
    const { definitions } = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'a' }, { id: '' }, { id: 7 }, {}, null, 'x', []]),
    });
    assert.deepEqual(
      definitions.map((d) => d.id),
      ['a'],
    );
  });

  it('narrows an unknown source to null', () => {
    const { definitions } = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'a', source: 'imported' }]),
    });
    assert.equal(definitions[0]?.source, null);
  });

  // A malformed half must not take the other one down with it.
  it('empties only the malformed half', () => {
    const brokenDefinitions = readLogDefinitions({
      customLogDefinitions: '{oops',
      favoriteLogDefinitions: '["a"]',
    });
    assert.deepEqual(brokenDefinitions.definitions, []);
    assert.deepEqual(brokenDefinitions.favorites, ['a']);

    const brokenFavorites = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'a' }]),
      favoriteLogDefinitions: 'nope',
    });
    assert.equal(brokenFavorites.definitions.length, 1);
    assert.deepEqual(brokenFavorites.favorites, []);
  });

  it('accepts already-parsed arrays', () => {
    const { definitions, favorites } = readLogDefinitions({
      customLogDefinitions: [{ ...userDefinition, fields: [{ id: 'dose', kind: 'dose' }] }],
      favoriteLogDefinitions: ['usr_m3k1'],
    });
    assert.deepEqual(definitions[0]?.fields, [
      { id: 'dose', kind: 'dose', label: null, unit: null },
    ]);
    assert.deepEqual(favorites, ['usr_m3k1']);
  });

  // A profile written before the Daily Log existed is the long-tail case: it
  // carries neither column and must narrow to empty, never to a guess.
  it('narrows a payload without either column to empty', () => {
    assert.deepEqual(readLogDefinitions({ name: 'Ada' }), EMPTY_LOG_DEFINITIONS);
    assert.deepEqual(
      readLogDefinitions({ customLogDefinitions: null, favoriteLogDefinitions: null }),
      EMPTY_LOG_DEFINITIONS,
    );
  });

  it('returns empty definitions for a non-object payload', () => {
    assert.deepEqual(readLogDefinitions(null), EMPTY_LOG_DEFINITIONS);
    assert.deepEqual(readLogDefinitions('nope'), EMPTY_LOG_DEFINITIONS);
    assert.deepEqual(readLogDefinitions([profilePayload]), EMPTY_LOG_DEFINITIONS);
  });
});

describe('resolveLogDefinitionLabel', () => {
  const definitions = readLogDefinitions(profilePayload);

  it('names a user-created definition', () => {
    assert.equal(resolveLogDefinitionLabel('usr_m3k1', definitions), 'Sertralin 50 mg');
  });

  // An override row keeps `source: 'catalog'` but carries the user's own label.
  it('names a renamed catalog entry', () => {
    assert.equal(resolveLogDefinitionLabel('magnesium', definitions), 'Magnesium abends');
  });

  it('returns null for an override that renamed nothing', () => {
    const inherited = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'alcohol', source: 'catalog', label: null }]),
    });
    assert.equal(resolveLogDefinitionLabel('alcohol', inherited), null);
  });

  // An untouched catalog slug never travels, and that is the correct answer
  // rather than a miss: the slug already says what it is.
  it('returns null for an id the payload does not carry', () => {
    assert.equal(resolveLogDefinitionLabel('creatine', definitions), null);
    assert.equal(resolveLogDefinitionLabel('usr_gone', EMPTY_LOG_DEFINITIONS), null);
  });
});
