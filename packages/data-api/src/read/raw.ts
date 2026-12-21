import {
  FULL_ACCESS,
  isCollection,
  type Collection,
  type GroupAccess,
} from '@zykeco/sync-protocol';

import { badRequest, notFound } from '../errors.js';
import {
  assertCursorState,
  decodeListCursor,
  encodeListCursor,
  type CursorState,
  type CursorValue,
  type SortOrder,
} from '../cursor.js';
import {
  and,
  bindId,
  collectionLiteral,
  frag,
  isJsonKey,
  jx,
  type Frag,
  type SqlClient,
} from '../sql.js';
import { readSnapshot } from './context.js';
import { DEFAULT_LIMIT, MAX_LIMIT, recordByIdStatement } from './list.js';
import { METRIC_KEY_COLLECTIONS } from './metric-keys.js';
import { hiddenScoreFilter } from './preferences.js';
import { rawRecord, RECORD_COLUMNS, recordOf, type RecordRow } from './records.js';
import {
  accessFingerprint,
  collectionCondition,
  projectRecord,
  withheldFields,
  withheldMeta,
} from './sharing.js';

export const MAX_RAW_FILTERS = 8;
const OPS = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
type Op = keyof typeof OPS;
const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/;

export interface RawFilter {
  key: string;
  op: Op;
  value: string | number;
}

/**
 * `key:op:value`. The value is a number when it reads as one (`5`, `-1.5`)
 * and text otherwise (`2026-12-01`); quote it (`"5"`) to compare as text.
 */
export function parseRawFilter(raw: string): RawFilter {
  const first = raw.indexOf(':');
  const second = first < 0 ? -1 : raw.indexOf(':', first + 1);
  if (first < 0 || second < 0) {
    throw badRequest('filter must be key:op:value', { filter: raw });
  }
  const key = raw.slice(0, first);
  const op = raw.slice(first + 1, second);
  const text = raw.slice(second + 1);
  if (!isJsonKey(key) || key.length > 64) {
    throw badRequest('a filter key is a top-level payload key of [A-Za-z0-9_]', { filter: raw });
  }
  if (!Object.hasOwn(OPS, op)) {
    throw badRequest('a filter op is one of eq, gt, gte, lt, lte', { filter: raw });
  }
  const quoted = text.length >= 2 && text.startsWith('"') && text.endsWith('"');
  const value = quoted ? text.slice(1, -1) : NUMBER.test(text) ? Number(text) : text;
  return { key, op: op as Op, value };
}

function collectionOf(name: string): Collection {
  if (!isCollection(name)) throw notFound(`unknown collection: ${name}`);
  return name;
}

export interface RawListParams {
  filter?: string[] | undefined;
  limit?: number | undefined;
  order?: SortOrder | undefined;
  cursor?: string | undefined;
}

/**
 * A filter condition that compares like with like: a number only against a
 * JSON number, a text only against a JSON string. Without the type guard,
 * SQLite's cross-type ordering (numbers sort before text) would let
 * `value:gt:5` match every record whose `value` is a string.
 */
function filterCondition(f: RawFilter, withheld: ReadonlySet<string>): Frag {
  // A withheld field reads as null for this reader, and null matches no filter.
  if (withheld.has(f.key)) return frag('0');
  const expr = jx(f.key);
  const types = typeof f.value === 'number' ? "('integer', 'real')" : "('text')";
  return frag(`json_type(payload, '$.${f.key}') IN ${types} AND ${expr} ${OPS[f.op]} ?`, f.value);
}

const projected = (rows: RecordRow[], access: GroupAccess): RecordRow[] =>
  rows.flatMap((r) => {
    const shared = projectRecord(r, access);
    return shared ? [shared] : [];
  });

/**
 * Raw records of one collection, as the app stored them, paginated by id.
 * Records `access` withholds are not read; withheld embedded fields read as
 * null (also for the filters), and `meta.withheld` names what was withheld.
 */
export async function listRawRecords(
  client: SqlClient,
  name: string,
  params: RawListParams,
  access: GroupAccess = FULL_ACCESS,
): Promise<{
  data: Record<string, unknown>[];
  nextCursor: string | null;
  meta?: { withheld: string[] };
}> {
  const collection = collectionOf(name);
  const limit = params.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw badRequest(`limit must be an integer from 1 to ${MAX_LIMIT}`, { parameter: 'limit' });
  }
  const filters = (params.filter ?? []).map(parseRawFilter);
  if (filters.length > MAX_RAW_FILTERS) {
    throw badRequest(`at most ${MAX_RAW_FILTERS} filters`, { parameter: 'filter' });
  }
  const order: SortOrder = params.order ?? 'asc';
  const resource = `records/${collection}`;
  const cursor =
    params.cursor === undefined ? null : decodeListCursor(params.cursor, resource, order, 1);

  const where = and(
    frag(`collection = ${collectionLiteral(collection)}`),
    ...filters.map((f) => filterCondition(f, withheldFields(collection, access))),
    METRIC_KEY_COLLECTIONS.has(collection) ? frag(hiddenScoreFilter(jx('metricKey'))) : undefined,
    collectionCondition(collection, access),
    cursor ? frag(`id ${order === 'asc' ? '>' : '<'} ?`, bindId(cursor.keys[0]!)) : undefined,
  );
  const { ctx, meta, results } = await readSnapshot(
    client,
    [
      {
        sql:
          `SELECT ${RECORD_COLUMNS} FROM records WHERE ${where.sql} ` +
          `ORDER BY id ${order === 'asc' ? 'ASC' : 'DESC'} LIMIT ?`,
        args: [...where.args, limit + 1],
      },
    ],
    { access },
  );
  const state: CursorState = {
    epoch: meta.epoch,
    scoreHidden: ctx.scoreHidden,
    access: accessFingerprint(access),
  };
  if (cursor) assertCursorState(cursor, state);
  const rows = (results[0] ?? []).map(recordOf);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    data: projected(page, access).map((r) => rawRecord(r)),
    nextCursor:
      rows.length > limit && last
        ? encodeListCursor(resource, state, order, [last.id as CursorValue])
        : null,
    ...withheldMeta([collection], access),
  };
}

/** One raw record with its attachment (`404` when absent, hidden or withheld). */
export async function getRawRecord(
  client: SqlClient,
  name: string,
  segment: string,
  access: GroupAccess = FULL_ACCESS,
): Promise<Record<string, unknown>> {
  const collection = collectionOf(name);
  const hidden = METRIC_KEY_COLLECTIONS.has(collection)
    ? frag(hiddenScoreFilter(jx('metricKey')))
    : undefined;
  const { results } = await readSnapshot(
    client,
    [
      recordByIdStatement(collection, segment, true, [
        hidden,
        collectionCondition(collection, access),
      ]),
    ],
    { access },
  );
  const row = results[0]?.[0];
  const shared = row ? projectRecord(recordOf(row), access) : null;
  if (!shared) throw notFound(`no ${collection} record with id ${segment}`);
  return rawRecord(shared, true);
}
