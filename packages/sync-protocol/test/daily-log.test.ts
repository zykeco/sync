import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createLogDefinitionIndex,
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

  // The server orders and compares entries on this string, so a day that is not
  // shaped like `YYYY-MM-DD` would sort into an arbitrary position and then be
  // presented as a real day. A malformed one is dropped exactly like a missing
  // one rather than passed through.
  it('returns null for an isoDate that is not shaped like a day', () => {
    for (const isoDate of [
      '2026-9-1',
      '20260901',
      '2026/09/01',
      'not-a-date',
      '2026-09-01T00:00',
    ]) {
      assert.equal(readLogEntry({ ...entryPayload, isoDate }), null);
    }
    assert.equal(readLogEntry({ ...entryPayload, isoDate: '2026-09-01' })?.isoDate, '2026-09-01');
  });

  // Shape only, on purpose: the app writes this column from a real date, so
  // rejecting an impossible day here would drop a real row over a technicality.
  it('accepts a well-shaped day without checking the calendar', () => {
    assert.equal(readLogEntry({ ...entryPayload, isoDate: '2026-02-30' })?.isoDate, '2026-02-30');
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
      fields: [{ id: 'dose', kind: 'dose', label: 'Dosis', unit: 'mg', options: null }],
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

  const readAffectsBaseline = (affectsBaseline: unknown) =>
    readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'a', affectsBaseline }]),
    }).definitions[0]?.affectsBaseline;

  it('maps the integer affectsBaseline column onto a boolean', () => {
    assert.equal(readAffectsBaseline(1), true);
    assert.equal(readAffectsBaseline(0), false);
    assert.equal(readAffectsBaseline(null), null);
    assert.equal(readAffectsBaseline(true), true);
    assert.equal(readAffectsBaseline(false), false);
    assert.equal(readAffectsBaseline('yes'), null);
  });

  // The column holds 1, 0 or null and nothing else, so a number outside that set
  // is corruption, not an unusual "true". Reading it as true would state
  // confidently that the day is excluded from the user's baselines.
  //
  // Fed through the already-parsed column rather than a JSON string, because
  // `JSON.stringify` turns NaN into null and would quietly weaken that case.
  it('narrows an out-of-contract affectsBaseline to null rather than guessing true', () => {
    const read = (affectsBaseline: unknown) =>
      readLogDefinitions({ customLogDefinitions: [{ id: 'a', affectsBaseline }] }).definitions[0]
        ?.affectsBaseline;

    for (const value of [2, -1, 0.5, Number.NaN, Infinity, '1', '0', [], {}]) {
      assert.equal(read(value), null);
    }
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
      { id: 'dose', kind: 'dose', label: 'Dosis', unit: 'mg', options: null },
      { id: 'count', kind: 'count', label: 'daily_log.fields.count', unit: null, options: null },
      {
        id: 'flat',
        kind: 'select',
        label: 'daily_log.fields.intensity',
        unit: null,
        options: null,
      },
      { id: 'plain', kind: 'time', label: 'Uhrzeit', unit: null, options: null },
      { id: 'bare', kind: null, label: null, unit: null, options: null },
    ]);
  });

  // A `select` entry stores only the option's `value`, so without this list a
  // reader holding `{ intensity: 'heavy' }` can only echo the key back.
  it("reads a select field's options from every shape they travel in", () => {
    const fields = JSON.stringify([
      {
        id: 'intensity',
        kind: 'select',
        label: { kind: 'text', text: 'Intensität' },
        options: [
          // What the user typed onto their own definition.
          { value: 'heavy', label: { kind: 'text', text: 'Schwer' } },
          // Catalog wording lives in the dictionary, so only the key travels.
          { value: 'light', label: { kind: 'i18n', key: 'daily_log.options.light' } },
          // The engine catalog schema's flat spelling of the same thing.
          { value: 'medium', labelKey: 'daily_log.options.medium' },
          // A label with no value matches no stored entry, so it explains
          // nothing and is dropped rather than listed as a loose word.
          { label: { kind: 'text', text: 'orphan' } },
          { value: '', label: 'empty' },
          { value: 7, label: 'numeric' },
          'not an option',
          null,
        ],
      },
      // Present but empty is not the same as absent: the field really offers
      // nothing, and that reads as `[]`.
      { id: 'empty_select', kind: 'select', options: [] },
      // Every other kind has no options at all, which is `null`, not `[]`.
      { id: 'dose', kind: 'dose', unit: 'mg' },
      // A select whose options did not travel is indistinguishable from a
      // non-select to a reader, and narrows the same way.
      { id: 'bare_select', kind: 'select' },
      { id: 'wrong_shape', kind: 'select', options: '["heavy"]' },
    ]);
    const definition = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'usr_a', fields }]),
    }).definitions[0];

    assert.deepEqual(definition?.fields, [
      {
        id: 'intensity',
        kind: 'select',
        label: 'Intensität',
        unit: null,
        options: [
          { value: 'heavy', label: 'Schwer' },
          { value: 'light', label: 'daily_log.options.light' },
          { value: 'medium', label: 'daily_log.options.medium' },
        ],
      },
      { id: 'empty_select', kind: 'select', label: null, unit: null, options: [] },
      { id: 'dose', kind: 'dose', label: null, unit: 'mg', options: null },
      { id: 'bare_select', kind: 'select', label: null, unit: null, options: null },
      { id: 'wrong_shape', kind: 'select', label: null, unit: null, options: null },
    ]);
  });

  // `options` is a `select`'s vocabulary and nothing else's, so the kind decides
  // whether the array is even looked at. A `dose` field carrying one is a
  // malformed row, and reading it would produce the exact shape `LogFieldRead`
  // documents as impossible — every other kind is null.
  it('ignores an options array on a field that is not a select', () => {
    const fields = JSON.stringify([
      { id: 'dose', kind: 'dose', unit: 'mg', options: [{ value: 'heavy', label: 'Schwer' }] },
      { id: 'count', kind: 'count', options: [{ value: 'one' }] },
      // The kind is unreadable, so we cannot tell this is a select — and then we
      // cannot claim these are its choices either. Unknown, not empty.
      { id: 'no_kind', options: [{ value: 'heavy' }] },
      { id: 'empty_kind', kind: '', options: [{ value: 'heavy' }] },
      { id: 'wrong_kind', kind: 7, options: [{ value: 'heavy' }] },
      // The real select right beside them still reads, which is the half of the
      // gate that would break silently if it were written the other way round.
      { id: 'intensity', kind: 'select', options: [{ value: 'heavy', label: 'Schwer' }] },
    ]);
    const definition = readLogDefinitions({
      customLogDefinitions: JSON.stringify([{ id: 'usr_a', fields }]),
    }).definitions[0];

    assert.deepEqual(definition?.fields, [
      { id: 'dose', kind: 'dose', label: null, unit: 'mg', options: null },
      { id: 'count', kind: 'count', label: null, unit: null, options: null },
      { id: 'no_kind', kind: null, label: null, unit: null, options: null },
      { id: 'empty_kind', kind: null, label: null, unit: null, options: null },
      { id: 'wrong_kind', kind: null, label: null, unit: null, options: null },
      {
        id: 'intensity',
        kind: 'select',
        label: null,
        unit: null,
        options: [{ value: 'heavy', label: 'Schwer' }],
      },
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
      { id: 'dose', kind: 'dose', label: null, unit: null, options: null },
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

  // The regression this guards: an unreadable payload used to hand back the
  // exported constant itself, so every empty read in the process was the same
  // object. A caller that sorted or appended to what it believed was its own
  // result silently rewrote every later one — and both MCP servers read the Log
  // once per request inside a long-lived process, so the damage outlived the
  // request that caused it.
  it('hands every caller its own result, so mutating one cannot reach the next', () => {
    const [parsed] = readLogDefinitions(profilePayload).definitions;
    assert.ok(parsed);

    const first = readLogDefinitions(null);
    first.favorites.push('leaked');
    first.definitions.push(parsed);

    assert.deepEqual(readLogDefinitions(null), { definitions: [], favorites: [] });
    assert.deepEqual(readLogDefinitions('nope'), { definitions: [], favorites: [] });
    assert.deepEqual(readLogDefinitions({ name: 'Ada' }), { definitions: [], favorites: [] });
    assert.deepEqual(EMPTY_LOG_DEFINITIONS, { definitions: [], favorites: [] });
  });
});

describe('EMPTY_LOG_DEFINITIONS', () => {
  // It is exported as the documented "nothing synced" value, so it is shared by
  // the whole process. Shared and mutable is a trap; freezing turns a consumer's
  // mistake into a throw at the mutation instead of a wrong answer somewhere
  // else entirely.
  it('is frozen, arrays included', () => {
    assert.equal(Object.isFrozen(EMPTY_LOG_DEFINITIONS), true);
    assert.equal(Object.isFrozen(EMPTY_LOG_DEFINITIONS.definitions), true);
    assert.equal(Object.isFrozen(EMPTY_LOG_DEFINITIONS.favorites), true);

    // Test files are ES modules, hence strict-mode code: the push throws rather
    // than being silently ignored.
    assert.throws(() => EMPTY_LOG_DEFINITIONS.favorites.push('usr_x'), TypeError);
    assert.deepEqual(EMPTY_LOG_DEFINITIONS.favorites, []);
    assert.deepEqual(EMPTY_LOG_DEFINITIONS.definitions, []);
  });

  // The regression here is a compile error rather than a wrong answer, so this
  // is the runtime shadow of it: the constant is typed readonly to match the
  // freeze, which is only safe because both public readers take the readonly
  // view. Narrow either parameter back to `UserLogDefinitions` and the
  // documented "nothing synced" value becomes the one argument the API refuses
  // — these two calls stop compiling while still passing here, which is exactly
  // why the pairing is written down instead of left to be rediscovered.
  it('is still accepted by both public readers', () => {
    assert.equal(createLogDefinitionIndex(EMPTY_LOG_DEFINITIONS).size, 0);
    assert.equal(resolveLogDefinitionLabel('usr_gone', EMPTY_LOG_DEFINITIONS), null);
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

describe('createLogDefinitionIndex', () => {
  it('keys the definitions by id', () => {
    const index = createLogDefinitionIndex(readLogDefinitions(profilePayload));

    assert.equal(index.size, 2);
    assert.equal(index.get('usr_m3k1')?.label, 'Sertralin 50 mg');
    assert.equal(index.get('magnesium')?.label, 'Magnesium abends');
    assert.equal(index.get('creatine'), undefined);
  });

  // The whole definition, not just its label: naming the entry is only half of
  // what a reader needs, and the field list is what turns a stored value into a
  // measurement or a word.
  it('carries the full definition, fields included', () => {
    const index = createLogDefinitionIndex(readLogDefinitions(profilePayload));

    assert.deepEqual(index.get('usr_m3k1')?.fields, [
      { id: 'dose', kind: 'dose', label: 'Dosis', unit: 'mg', options: null },
    ]);
    assert.equal(index.get('usr_m3k1')?.affectsBaseline, false);
    // The override is sparse, so its null still means "inherit from the catalog".
    assert.equal(index.get('magnesium')?.fields, null);
  });

  it('answers exactly what the linear lookup answers', () => {
    const parsed = readLogDefinitions(profilePayload);
    const index = createLogDefinitionIndex(parsed);

    for (const id of ['usr_m3k1', 'magnesium', 'creatine', 'usr_gone']) {
      assert.equal(index.get(id)?.label ?? null, resolveLogDefinitionLabel(id, parsed));
    }
  });

  // A definition id is unique per user, so a duplicate is a malformed payload
  // rather than a choice — and the first wins, which is what the scan gave.
  it('keeps the first of a duplicated id', () => {
    const index = createLogDefinitionIndex(
      readLogDefinitions({
        customLogDefinitions: JSON.stringify([
          { id: 'usr_a', label: 'first' },
          { id: 'usr_a', label: 'second' },
        ]),
      }),
    );

    assert.equal(index.size, 1);
    assert.equal(index.get('usr_a')?.label, 'first');
  });

  it('is empty for a payload that carries nothing', () => {
    assert.equal(createLogDefinitionIndex(EMPTY_LOG_DEFINITIONS).size, 0);
    assert.equal(createLogDefinitionIndex(readLogDefinitions(null)).size, 0);
  });
});
