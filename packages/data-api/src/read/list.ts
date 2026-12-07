import type { Collection } from '@zykeco/sync-protocol';

import {
  assertCursorEpoch,
  decodeListCursor,
  encodeListCursor,
  type CursorValue,
  type SortOrder,
} from '../cursor.js';
import { badRequest, notFound } from '../errors.js';
import {
  and,
  bindId,
  frag,
  jx,
  marks,
  rowsOf,
  type Frag,
  type SqlClient,
  type SqlValue,
} from '../sql.js';
import { loadReadContext, META_STATEMENT, storeMetaOf, type ReadContext } from './context.js';
import { hiddenScoreFilter } from './preferences.js';
import { parseInstant, parseIsoDate } from './ranges.js';
import { idCandidates, RECORD_COLUMNS, recordOf, type RecordRow } from './records.js';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

/** The query parameters a list endpoint understands, already shape-checked by the route. */
export interface ListParams {
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  order?: SortOrder | undefined;
  cursor?: string | undefined;
  /** Repeatable filters (`metric`), the single-valued ones (`deviceId`, `definition`, `kind`). */
  metric?: string[] | undefined;
  deviceId?: string | undefined;
  definition?: string | undefined;
  kind?: string | undefined;
  include?: string[] | undefined;
}

export interface RangeDef {
  /** The payload key the range applies to. */
  key: string;
  /** `date`: ISO dates, both ends inclusive. `instant`: UTC ms or ISO date-time, `[from, to)`. */
  kind: 'date' | 'instant';
  required?: boolean;
  /** The longest `to - from` allowed (instants only). */
  maxSpanMs?: number;
}

export interface ListResourceDef {
  /** The path segment under `/v1/data` (also binds cursors to the resource). */
  name: string;
  collection: Collection;
  /**
   * Payload keys the list is sorted by; the record id is the final tiebreaker.
   * A key the payload may lack names the value it sorts as instead
   * (`{ key, ifNull }`); a plain key is required, and a record without it
   * cannot be ordered and is left out.
   */
  sort: readonly (string | { key: string; ifNull: number })[];
  range?: RangeDef;
  /** Extra conditions from the query (filters). */
  filters?: (params: ListParams) => (Frag | undefined)[];
  /** Whether the Ready Score family is filtered by `metricKey` (metric collections). */
  hideScores?: boolean;
  /** Whether `present` needs the timezone history. */
  timezones?: boolean;
  /** The typed shape of one record; `null` drops a record the read layer cannot present. */
  present: (row: RecordRow, ctx: ReadContext) => Record<string, unknown> | null;
  /** Sibling fields of the page (`definitions` of log entries). */
  extra?: (
    data: Record<string, unknown>[],
    ctx: ReadContext,
    params: ListParams,
  ) => Record<string, unknown>;
  /** Whether `/{id}` exists, and whether it carries the attachment. */
  byId?: { attachment: boolean };
}

export interface ListPage {
  data: Record<string, unknown>[];
  nextCursor: string | null;
  [extra: string]: unknown;
}

function rangeConditions(def: ListResourceDef, params: ListParams): Frag[] {
  const range = def.range;
  if (!range) return [];
  if (range.required && (params.from === undefined || params.to === undefined)) {
    throw badRequest('from and to are required', { parameters: ['from', 'to'] });
  }
  const expr = jx(range.key);
  const out: Frag[] = [];
  if (range.kind === 'date') {
    const from = params.from === undefined ? undefined : parseIsoDate('from', params.from);
    const to = params.to === undefined ? undefined : parseIsoDate('to', params.to);
    if (from !== undefined && to !== undefined && from > to) {
      throw badRequest('from must not be after to');
    }
    if (from !== undefined) out.push(frag(`${expr} >= ?`, from));
    if (to !== undefined) out.push(frag(`${expr} <= ?`, to));
    return out;
  }
  const from = params.from === undefined ? undefined : parseInstant('from', params.from);
  const to = params.to === undefined ? undefined : parseInstant('to', params.to);
  if (from !== undefined && to !== undefined) {
    if (from >= to) throw badRequest('from must be before to');
    if (range.maxSpanMs !== undefined && to - from > range.maxSpanMs) {
      throw badRequest(`the range from..to may span at most ${range.maxSpanMs / 86_400_000} days`);
    }
  }
  if (from !== undefined) out.push(frag(`${expr} >= ?`, from));
  if (to !== undefined) out.push(frag(`${expr} < ?`, to));
  return out;
}

function limitOf(params: ListParams): number {
  const limit = params.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw badRequest(`limit must be an integer from 1 to ${MAX_LIMIT}`, { parameter: 'limit' });
  }
  return limit;
}

const bindSortValue = (value: CursorValue, isId: boolean): SqlValue =>
  isId ? bindId(value) : value;

/**
 * One page of a typed resource, keyset-paginated over `(sort keys…, id)` in
 * one direction. Records whose required sort keys are missing cannot be ordered and are
 * left out. Score hiding runs in SQL, so a page is never short because of it
 * and the row count reveals nothing.
 */
export async function listResource(
  client: SqlClient,
  def: ListResourceDef,
  params: ListParams,
): Promise<ListPage> {
  const limit = limitOf(params);
  const order: SortOrder = params.order ?? 'desc';
  const conditions = rangeConditions(def, params);
  const ctx = await loadReadContext(client, { timezones: def.timezones ?? false });

  const sortExprs = def.sort.map((k) =>
    typeof k === 'string' ? jx(k) : `coalesce(${jx(k.key)}, ${Number(k.ifNull)})`,
  );
  const requiredExprs = def.sort.flatMap((k) => (typeof k === 'string' ? [jx(k)] : []));
  const hidden = def.hideScores ? hiddenScoreFilter(ctx.prefs, jx('metricKey')) : null;

  const cursor =
    params.cursor === undefined
      ? null
      : decodeListCursor(params.cursor, def.name, order, def.sort.length + 1);
  const after = cursor?.keys ?? null;

  const cmp = order === 'asc' ? '>' : '<';
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const where = and(
    frag('collection = ?', def.collection),
    ...requiredExprs.map((e) => frag(`${e} IS NOT NULL`)),
    ...conditions,
    ...(def.filters?.(params) ?? []),
    hidden ? frag(hidden) : undefined,
    after
      ? frag(
          `(${[...sortExprs, 'id'].join(', ')}) ${cmp} (${marks(after.length)})`,
          ...after.map((v, i) => bindSortValue(v, i === after.length - 1)),
        )
      : undefined,
  );
  const select = [RECORD_COLUMNS, ...sortExprs.map((e, i) => `${e} AS s${i}`)].join(', ');
  const orderBy = [...sortExprs.map((_, i) => `s${i} ${dir}`), `id ${dir}`].join(', ');

  // The epoch is read in the same snapshot as the rows, so a cursor is checked
  // against the data it pages through.
  const [metaResult, result] = await client.batch(
    [
      META_STATEMENT,
      {
        sql: `SELECT ${select} FROM records WHERE ${where.sql} ORDER BY ${orderBy} LIMIT ?`,
        args: [...where.args, limit + 1],
      },
    ],
    'read',
  );
  const epoch = storeMetaOf(rowsOf(metaResult)).epoch;
  if (cursor) assertCursorEpoch(cursor.epoch, epoch);

  const rows = rowsOf(result);
  const page = rows.slice(0, limit);
  const data: Record<string, unknown>[] = [];
  for (const row of page) {
    const presented = def.present(recordOf(row), ctx);
    if (presented) data.push(presented);
  }
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? encodeListCursor(def.name, epoch, order, [
          ...def.sort.map((_, i) => last[`s${i}`] as CursorValue),
          last.id as CursorValue,
        ])
      : null;
  return { data, nextCursor, ...(def.extra?.(data, ctx, params) ?? {}) };
}

/** One record of a typed resource by its id (`404` when absent or hidden). */
export async function getResource(
  client: SqlClient,
  def: ListResourceDef,
  segment: string,
): Promise<Record<string, unknown>> {
  if (!def.byId) throw notFound();
  const ctx = await loadReadContext(client, { timezones: def.timezones ?? false });
  const row = await readRecordById(client, def.collection, segment, def.byId.attachment);
  if (!row) throw notFound(`no ${def.name} record with id ${segment}`);
  const presented = def.present(row, ctx);
  if (!presented) throw notFound(`no ${def.name} record with id ${segment}`);
  return presented;
}

/** A record by path segment id, with or without its attachment. */
export async function readRecordById(
  client: SqlClient,
  collection: string,
  segment: string,
  withAttachment: boolean,
  extraCondition?: string | null,
): Promise<RecordRow | null> {
  const ids = idCandidates(segment);
  const columns = withAttachment ? `${RECORD_COLUMNS}, attachment` : RECORD_COLUMNS;
  const [result] = await client.batch(
    [
      {
        sql:
          `SELECT ${columns} FROM records WHERE collection = ? AND id IN (${marks(ids.length)})` +
          (extraCondition ? ` AND ${extraCondition}` : '') +
          " ORDER BY typeof(id) = 'integer' DESC LIMIT 1",
        args: [collection, ...ids.map(bindId)],
      },
    ],
    'read',
  );
  const row = rowsOf(result)[0];
  return row ? recordOf(row) : null;
}
