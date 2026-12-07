import { isCollection, type Collection } from '@zykeco/sync-protocol';

import { badRequest, notFound } from '../errors.js';
import { and, frag, isJsonKey, jx, rowsOf, type Frag, type SqlClient } from '../sql.js';
import {
  assertCursorEpoch,
  decodeListCursor,
  encodeListCursor,
  type CursorValue,
  type SortOrder,
} from '../cursor.js';
import { loadReadContext, META_STATEMENT, storeMetaOf } from './context.js';
import { DEFAULT_LIMIT, MAX_LIMIT, readRecordById } from './list.js';
import { METRIC_KEY_COLLECTIONS } from './metric-keys.js';
import { hiddenScoreFilter } from './preferences.js';
import { rawRecord, RECORD_COLUMNS, recordOf } from './records.js';
import { bindId } from '../sql.js';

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

/** Raw records of one collection, as the app stored them, paginated by id. */
export async function listRawRecords(
  client: SqlClient,
  name: string,
  params: RawListParams,
): Promise<{ data: Record<string, unknown>[]; nextCursor: string | null }> {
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

  const ctx = await loadReadContext(client);
  const hidden = METRIC_KEY_COLLECTIONS.has(collection)
    ? hiddenScoreFilter(ctx.prefs, jx('metricKey'))
    : null;
  const where = and(
    frag('collection = ?', collection),
    ...filters.map((f): Frag => frag(`${jx(f.key)} ${OPS[f.op]} ?`, f.value)),
    hidden ? frag(hidden) : undefined,
    cursor ? frag(`id ${order === 'asc' ? '>' : '<'} ?`, bindId(cursor.keys[0]!)) : undefined,
  );
  const [meta, result] = await client.batch(
    [
      META_STATEMENT,
      {
        sql:
          `SELECT ${RECORD_COLUMNS} FROM records WHERE ${where.sql} ` +
          `ORDER BY id ${order === 'asc' ? 'ASC' : 'DESC'} LIMIT ?`,
        args: [...where.args, limit + 1],
      },
    ],
    'read',
  );
  const epoch = storeMetaOf(rowsOf(meta)).epoch;
  if (cursor) assertCursorEpoch(cursor.epoch, epoch);
  const rows = rowsOf(result).map(recordOf);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    data: page.map((r) => rawRecord(r)),
    nextCursor:
      rows.length > limit && last
        ? encodeListCursor(resource, epoch, order, [last.id as CursorValue])
        : null,
  };
}

/** One raw record with its attachment (`404` when absent or hidden). */
export async function getRawRecord(
  client: SqlClient,
  name: string,
  segment: string,
): Promise<Record<string, unknown>> {
  const collection = collectionOf(name);
  const ctx = await loadReadContext(client);
  const hidden = METRIC_KEY_COLLECTIONS.has(collection)
    ? hiddenScoreFilter(ctx.prefs, jx('metricKey'))
    : null;
  const row = await readRecordById(client, collection, segment, true, hidden);
  if (!row) throw notFound(`no ${collection} record with id ${segment}`);
  return rawRecord(row, true);
}
