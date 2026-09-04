import { Type, type Static } from '@sinclair/typebox';

/**
 * The two shapes the Daily Log arrives in, narrowed for reading.
 *
 * The Log has two halves and they travel differently. **Entries** are what the
 * user logged on a given day — a definition id, the day the entry is attributed
 * to, and a small map of field values. They are data, so they ride the ordinary
 * record path in their own `log_entries` collection. **Definitions** are the
 * configuration describing what the user tracks: the label, the category, the
 * fields an entry may carry.
 *
 * Definitions get no collection of their own. The mobile app projects the
 * user-authored ones onto the `user_profile` payload as two JSON-**string**
 * fields, `customLogDefinitions` and `favoriteLogDefinitions` — which is why
 * {@link readLogDefinitions} is handed an already-parsed payload and still has
 * parsing left to do. Configuration is small, changes rarely and is always read
 * whole; giving it a stream of its own would buy nothing.
 *
 * **Read-side narrowing only — never wire this into a request validator.** Same
 * reasoning as `user-profile.ts`: both servers route every collection through
 * one handler with one schema (`RecordsBatchWrite`), whose `payload` is an open
 * object on purpose, so a newer mobile build can add a field without 400-ing
 * against an older server. There is no seam for a per-collection payload schema,
 * and adding one would break forward compatibility.
 *
 * **Only user-authored definitions travel.** A shipped catalog definition the
 * user never touched carries content-studio copy that every app build already
 * has, not user data, so it is deliberately absent rather than lost. A
 * `definitionId` a server does not recognise is therefore a catalog entry from
 * some app version — the slug is self-descriptive enough to present as-is — and
 * never a gap to repair. What *does* arrive under a catalog id is an override
 * row: the user re-worded or re-configured that entry, and their wording is
 * user data like any other.
 */

/** A field's stored value. Mirrors `LogValue` in the mobile app. */
export type LogValue = number | string;

/**
 * The `log_entries` payload, as far as a server reads it.
 *
 * Deliberately partial and open, like the `user_profile` payload: the row may
 * carry fields no server interprets, and `additionalProperties` keeps those —
 * and anything a later build adds — flowing through untouched.
 */
export const LogEntryPayload = Type.Object(
  {
    /** Catalog slug, or `usr_…` for a definition the user created. */
    definitionId: Type.Optional(Type.String()),
    /** The local calendar day (`YYYY-MM-DD`) the entry is *attributed* to. */
    isoDate: Type.Optional(Type.String()),
    /**
     * When the entry was actually typed (Unix ms). Differs from `isoDate` on a
     * backdated entry, which is the normal case rather than the exception.
     */
    recordedAt: Type.Optional(Type.Integer()),
    /**
     * `Record<fieldId, number | string>`, `{}` for a fieldless definition. The
     * app parses it before sending, but a string is accepted too — see
     * {@link readLogEntry}.
     */
    values: Type.Optional(
      Type.Union([
        Type.String(),
        Type.Record(Type.String(), Type.Union([Type.Number(), Type.String()])),
      ]),
    ),
    /** How the entry came to exist — `user` today. */
    source: Type.Optional(Type.String()),
    createdAt: Type.Optional(Type.Integer()),
    updatedAt: Type.Optional(Type.Integer()),
  },
  { additionalProperties: true },
);
export type LogEntryPayload = Static<typeof LogEntryPayload>;

/** One log entry, every field narrowed to something a server can present. */
export interface LogEntryRead {
  definitionId: string;
  isoDate: string;
  recordedAt: number | null;
  values: Record<string, LogValue>;
  source: string | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/** Prefix marking a definition the user created. Catalog ids are bare slugs. */
export const USER_LOG_DEFINITION_PREFIX = 'usr_';

/**
 * Whether an id belongs to a user-created definition.
 *
 * Worth asking before reporting an unknown id: a `usr_…` id that resolves to
 * nothing means the definition genuinely did not sync, while a bare slug that
 * resolves to nothing is the expected shape of an untouched catalog entry.
 */
export function isUserLogDefinitionId(id: string): boolean {
  return id.startsWith(USER_LOG_DEFINITION_PREFIX);
}

/**
 * One choice of a `select` field.
 *
 * A `select` entry stores the option's `value` and nothing else, so a reader
 * holding `{ intensity: 'heavy' }` and no option list can only echo the key back
 * at the user. Carrying the list is what turns that key into a word.
 */
export interface LogSelectOptionRead {
  /** The stable key stored in an entry's values map — never re-worded. */
  value: string;
  /** Display text, or the i18n key when only a device can resolve it. Null when absent. */
  label: string | null;
}

/** One field of a definition. `kind` is `count` | `dose` | `time` | `duration` | `select`. */
export interface LogFieldRead {
  id: string;
  kind: string | null;
  label: string | null;
  unit: string | null;
  /**
   * The choices a `select` field offers. `null` on every other kind, and on a
   * `select` whose options did not travel — the same null-means-unknown
   * discipline as {@link LogDefinitionRead.fields}, so a reader never presents
   * "no choices" for a field whose choices it simply cannot see.
   */
  options: LogSelectOptionRead[] | null;
}

/** Where a definition's identity comes from: the shipped catalog, or the user. */
export const LOG_DEFINITION_SOURCES = ['catalog', 'user'] as const;
export type LogDefinitionSource = (typeof LOG_DEFINITION_SOURCES)[number];

/**
 * One projected definition.
 *
 * It is the mobile *row*, not the resolved definition the app renders — the
 * resolved one has the catalog merged in, and shipping that would freeze one
 * build's translated copy into the user's data. So for `source: 'catalog'` a
 * `null` here means "inherit from the catalog", not "empty", and a reader must
 * not present it as a value the user cleared.
 */
export interface LogDefinitionRead {
  id: string;
  source: LogDefinitionSource | null;
  label: string | null;
  category: string | null;
  fields: LogFieldRead[] | null;
  affectsBaseline: boolean | null;
  favoriteOrder: number | null;
  archivedAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
}

/**
 * The Log's configuration as it travels: the definitions the user authored, and
 * the favourites list as bare ids in the order the user sorted it. A favourite
 * may name a catalog entry that has no definition here — the id is a
 * definition's identity on every device, so an untouched catalog favourite
 * needs no body to travel with it.
 */
export interface UserLogDefinitions {
  definitions: LogDefinitionRead[];
  favorites: string[];
}

/**
 * A {@link UserLogDefinitions} nobody may mutate — see {@link EMPTY_LOG_DEFINITIONS}.
 *
 * A separate view rather than `readonly` on {@link UserLogDefinitions} itself,
 * because the two are not the same promise. A *result* belongs to whoever asked
 * for it and stays theirs to sort, filter and append to; the shared constant is
 * everybody's and therefore nobody's, so it is the only one that has to say
 * "hands off" in the type.
 *
 * It is also what the reading helpers below take, because a readonly parameter
 * accepts a mutable argument as happily as a frozen one. Widening them is
 * strictly more permissive — it costs no caller anything — and it is what lets
 * the constant be passed like any other value instead of being the one argument
 * the public API rejects.
 */
export interface ReadonlyUserLogDefinitions {
  readonly definitions: readonly LogDefinitionRead[];
  readonly favorites: readonly string[];
}

/**
 * What a profile that predates the Daily Log — or no profile at all — narrows to.
 *
 * Frozen, arrays included, because it is exported as *the* documented "nothing
 * synced" value and is therefore shared by every caller in the process. A value
 * that is both shared and mutable is a trap: one consumer sorting or pushing
 * into what it believes is its own empty result would silently rewrite the
 * constant for everybody, and both MCP servers read the Log per request inside a
 * long-lived process, so the damage would outlive the request that caused it.
 * Freezing makes that mistake fail loudly at the mutation instead of quietly at
 * some unrelated read. `Object.freeze` is shallow, so each array is frozen in
 * turn — freezing only the wrapper would leave exactly the hole this closes.
 *
 * Typed {@link ReadonlyUserLogDefinitions} so the type says what the runtime
 * already enforced. Annotated as a plain {@link UserLogDefinitions} it compiled
 * `EMPTY_LOG_DEFINITIONS.favorites.push(…)` without a word and threw only once
 * that line finally ran — the freeze caught the mistake, but at the latest
 * possible moment and in whichever request happened to hit it first. The freeze
 * stays regardless: it is what still catches a caller who erased the type with a
 * cast, or who reached the constant from plain JavaScript.
 *
 * Note this is only the constant. {@link readLogDefinitions} hands back a fresh
 * object every time, so an ordinary result stays the caller's to mutate.
 */
export const EMPTY_LOG_DEFINITIONS: ReadonlyUserLogDefinitions = Object.freeze({
  definitions: [] as LogDefinitionRead[],
  favorites: [] as string[],
});
Object.freeze(EMPTY_LOG_DEFINITIONS.definitions);
Object.freeze(EMPTY_LOG_DEFINITIONS.favorites);

function pick<T extends string>(
  source: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T | null {
  const value = source[key];
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

function pickString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function pickNumber(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * `affects_baseline` is a SQLite integer column, so it arrives as 1, 0 or null
 * rather than as a boolean. A real boolean is accepted too, for a payload
 * written by anything that went through a JSON-shaped layer first.
 *
 * Exactly 1 and 0 — nothing else. The contract names three values, so a `2`, a
 * `-1` or a `0.5` is not an unusual "true", it is a value this column cannot
 * hold, and the C-style "non-zero is true" reading would turn corruption into a
 * confident answer about whether the user's day counts towards their baselines.
 * `null` says "unknown", which is what the file promises everywhere else and is
 * the only honest reading of a number that should not exist.
 */
function readFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 1) return true;
  if (value === 0) return false;
  return null;
}

/**
 * `isoDate`'s shape, and deliberately only its shape.
 *
 * A calendar check does not belong here: the app writes this column from a real
 * date and already guarantees the day exists, so rejecting a `2026-02-30` would
 * drop a real row over a technicality no reader would have noticed. What the
 * pattern does catch is the failure that matters — the server compares and
 * orders entries on this string, so a `2026-9-1` or a `20260901` would sort into
 * an arbitrary position and then be shown to the user as a genuine day.
 */
const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `JSON.parse` that answers `null` instead of throwing. Every payload here is untrusted. */
function safeParse(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** Parse a JSON string into an array. `null` for anything that is not one. */
function parseJsonArray(value: string): unknown[] | null {
  const parsed = safeParse(value);
  return Array.isArray(parsed) ? parsed : null;
}

/**
 * An entry's `values` map.
 *
 * Accepted both already parsed and as a JSON string. The app parses the column
 * before sending, so the object is the real wire shape — but the string is what
 * the database holds, and tolerating it means a hand-written row, an older
 * client, or a row copied straight out of SQLite still reads.
 *
 * Anything unusable narrows to `{}` rather than to `null`: an entry with no
 * readable values is still a real entry (a fieldless definition is a plain
 * checkbox and carries `{}` by design), so the caller has nothing to branch on.
 */
function readLogValues(value: unknown): Record<string, LogValue> {
  const source = typeof value === 'string' ? safeParse(value) : value;
  if (!isPlainObject(source)) return {};

  const values: Record<string, LogValue> = {};
  for (const [key, entry] of Object.entries(source)) {
    // Only the two stored kinds survive. A null, a boolean or a nested object
    // is not a field value this app ever writes, and passing one through would
    // hand a reader something it would have to render as a measurement.
    if (typeof entry === 'number' || typeof entry === 'string') values[key] = entry;
  }
  return values;
}

/**
 * Narrow one `log_entries` payload.
 *
 * `null` — not a partially-filled object — when the payload is not an object or
 * lacks either half of its identity. A row without a `definitionId` names
 * nothing and a row without an `isoDate` belongs to no day; neither can be
 * presented, and inventing a placeholder for either would put a fabricated day
 * or a fabricated habit in front of the user. An `isoDate` that is present but
 * not shaped like a day is the same failure wearing a disguise, so it is
 * dropped the same way — see {@link ISO_DATE_SHAPE}. Everything else narrows
 * field by field and never throws.
 */
export function readLogEntry(payload: unknown): LogEntryRead | null {
  if (!isPlainObject(payload)) return null;

  const definitionId = pickString(payload, 'definitionId');
  const isoDate = pickString(payload, 'isoDate');
  if (definitionId === null || isoDate === null || !ISO_DATE_SHAPE.test(isoDate)) return null;

  return {
    definitionId,
    isoDate,
    recordedAt: pickNumber(payload, 'recordedAt'),
    values: readLogValues(payload.values),
    source: pickString(payload, 'source'),
    createdAt: pickNumber(payload, 'createdAt'),
    updatedAt: pickNumber(payload, 'updatedAt'),
  };
}

/**
 * A display name, across every shape one can arrive in.
 *
 * `fields` is the mobile row's own JSON, so a `label` there is that app's tagged
 * label: `{ kind: 'text', text }` for what the user typed,
 * `{ kind: 'i18n', key }` for catalog wording that lives in the translations
 * dictionary. Only a device with the dictionary can resolve a key, so the key
 * itself is returned — dotted and descriptive, which serves a reader that has to
 * name the thing better than a `null` does. `labelKey` is the catalog schema's
 * flat spelling of the same thing and is accepted as a fallback, so an
 * engine-shaped or hand-written row still reads.
 *
 * Shared by fields and by a `select`'s options because both carry that same
 * tagged label — one function so a label can never resolve one way in a field
 * and another way in the option list right beside it.
 */
function readLabel(source: Record<string, unknown>): string | null {
  const label = source.label;
  if (typeof label === 'string') return label.length > 0 ? label : null;
  if (isPlainObject(label)) {
    return pickString(label, 'text') ?? pickString(label, 'key') ?? pickString(source, 'labelKey');
  }
  return pickString(source, 'labelKey');
}

/**
 * A `select` field's option list.
 *
 * Only reached for a field that reads as a `select` — {@link readLogFields} owns
 * that gate — so `null` here means one thing: a select whose options did not
 * travel. A reader must not present that as a field with no choices; `[]` is the
 * select that genuinely offers nothing.
 *
 * No JSON-string tolerance here, unlike {@link readLogFields}: options are never
 * a column of their own, they ride inside `fields`, so by the time one is seen
 * the surrounding JSON has already been parsed.
 *
 * An option without a non-empty `value` is dropped rather than kept: the value
 * is the only half an entry stores, so an option that cannot be matched against
 * a stored value explains nothing — it would just be a loose word in a list.
 */
function readSelectOptions(value: unknown): LogSelectOptionRead[] | null {
  if (!Array.isArray(value)) return null;

  const options: LogSelectOptionRead[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const optionValue = pickString(entry, 'value');
    if (optionValue === null) continue;
    options.push({ value: optionValue, label: readLabel(entry) });
  }
  return options;
}

/**
 * A definition's `fields`, which is itself a JSON string nested inside the
 * already-JSON-encoded definitions column.
 *
 * `null` and `[]` mean different things here and must not be collapsed: `null`
 * is "inherit from the catalog" — the sparse-override model's whole point —
 * while `[]` is a definition that really has no fields, i.e. a plain checkbox.
 * So anything absent or unparseable narrows to `null`, never to `[]`: guessing
 * "no fields" for a catalog override would silently drop the shipped ones.
 */
function readLogFields(value: unknown): LogFieldRead[] | null {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string' && value.length > 0
      ? parseJsonArray(value)
      : null;
  if (raw === null) return null;

  const fields: LogFieldRead[] = [];
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue;
    const id = pickString(entry, 'id');
    if (id === null) continue;
    const kind = pickString(entry, 'kind');
    fields.push({
      id,
      kind,
      label: readLabel(entry),
      unit: pickString(entry, 'unit'),
      // Options belong to a `select` and to no other kind, so the parse is gated
      // on the kind rather than on an array simply being present. A malformed
      // `dose` field carrying an `options` array would otherwise narrow to the
      // one shape {@link LogFieldRead.options} promises cannot exist, and a
      // reader trusting that promise would offer choices for a field that has
      // none.
      //
      // The gate covers the unreadable kind too — `pickString` has already
      // narrowed that to `null` — and `null` is the right answer for the options
      // as well: if we cannot tell this is a select field, we cannot claim these
      // are its choices. That is the same null-means-unknown rule the rest of
      // this file runs on, applied one level deeper, not an accident of how the
      // condition happens to be written.
      options: kind === 'select' ? readSelectOptions(entry.options) : null,
    });
  }
  return fields;
}

/** One of the two projected columns: a JSON string, an array, or unusable. */
function readColumnArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length === 0) return [];
  return parseJsonArray(value) ?? [];
}

function readLogDefinition(entry: unknown): LogDefinitionRead | null {
  if (!isPlainObject(entry)) return null;

  // The id is the definition's identity on every device — entries and the
  // favourites list both reference it — so a row without one resolves nothing
  // and is dropped rather than given a generated stand-in.
  const id = pickString(entry, 'id');
  if (id === null) return null;

  return {
    id,
    source: pick(entry, 'source', LOG_DEFINITION_SOURCES),
    label: pickString(entry, 'label'),
    category: pickString(entry, 'category'),
    fields: readLogFields(entry.fields),
    affectsBaseline: readFlag(entry.affectsBaseline),
    favoriteOrder: pickNumber(entry, 'favoriteOrder'),
    archivedAt: pickNumber(entry, 'archivedAt'),
    createdAt: pickNumber(entry, 'createdAt'),
    updatedAt: pickNumber(entry, 'updatedAt'),
  };
}

/**
 * Narrow the Daily Log's configuration out of a `user_profile` payload.
 *
 * Both columns are JSON-encoded strings, so they arrive as strings inside an
 * already-parsed payload; an already-parsed array is accepted as well, for a
 * caller that unpacked them first. Each half is independent: a malformed
 * `customLogDefinitions` still leaves the favourites readable, and vice versa.
 *
 * Never throws and never rejects. A legacy profile written before the Log
 * existed, an unknown `source`, a definition without an id — each narrows to
 * empty or to `null` rather than failing the read, because a server must keep
 * answering when its client is newer, older, or wrong.
 *
 * Every return builds a fresh object — the empty one included, which is why it
 * is not {@link EMPTY_LOG_DEFINITIONS}. Handing the shared constant back would
 * make an unreadable payload's result quietly aliased to every other one, so a
 * caller that sorted or appended to what looked like its own empty result would
 * corrupt reads it never touched. A result belongs to whoever asked for it.
 */
export function readLogDefinitions(payload: unknown): UserLogDefinitions {
  if (!isPlainObject(payload)) return { definitions: [], favorites: [] };

  const definitions: LogDefinitionRead[] = [];
  for (const entry of readColumnArray(payload.customLogDefinitions)) {
    const definition = readLogDefinition(entry);
    if (definition !== null) definitions.push(definition);
  }

  // Bare ids, in the order the user sorted them — the order is the data here,
  // so it is preserved exactly and only non-strings are dropped.
  const favorites = readColumnArray(payload.favoriteLogDefinitions).filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );

  return { definitions, favorites };
}

/**
 * The name to show for a definition id, or `null` when this payload cannot name
 * it.
 *
 * Covers both kinds of user-authored name: a `usr_…` definition the user
 * created, and a shipped catalog entry they renamed — an override row keeps
 * `source: 'catalog'` but carries the user's own label.
 *
 * An untouched catalog slug is not in the payload at all and resolves to `null`.
 * That is the correct answer rather than a miss: its name is translated content
 * a server never sees, and the slug itself (`magnesium`, `alcohol`) already says
 * what it is.
 *
 * Reads its argument and never touches it, hence the readonly view — which an
 * ordinary result satisfies just as well as {@link EMPTY_LOG_DEFINITIONS}.
 */
export function resolveLogDefinitionLabel(
  definitionId: string,
  definitions: ReadonlyUserLogDefinitions,
): string | null {
  const match = definitions.definitions.find((definition) => definition.id === definitionId);
  return match?.label ?? null;
}

/**
 * The same definitions, keyed by id, for a caller that resolves many.
 *
 * {@link resolveLogDefinitionLabel} scans the list once per lookup, which is
 * free for the one-off but not for a page of entries: a request answering 500
 * rows against a user's definitions pays that scan 500 times over. Build this
 * once per request and each row is a hash lookup.
 *
 * It hands back the whole {@link LogDefinitionRead}, not just a label, because
 * naming the entry is only half of what a reader needs — the field list is what
 * turns a stored `{ dose: 50 }` into "50 mg" and a `select` value into a word,
 * and that lives on the same definition the label came from.
 *
 * A definition id is unique per user, so a duplicate means a malformed payload
 * rather than a choice; the first wins, which is the answer the linear scan
 * already gave.
 *
 * Takes the readonly view for the same reason as {@link resolveLogDefinitionLabel}
 * — the input is only read from. The `Map` it builds is new and is the caller's
 * own, so it stays an ordinary mutable one.
 */
export function createLogDefinitionIndex(
  definitions: ReadonlyUserLogDefinitions,
): Map<string, LogDefinitionRead> {
  const index = new Map<string, LogDefinitionRead>();
  for (const definition of definitions.definitions) {
    if (!index.has(definition.id)) index.set(definition.id, definition);
  }
  return index;
}
