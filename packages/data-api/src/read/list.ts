import { FULL_ACCESS, type Collection, type GroupAccess } from '@zykeco/sync-protocol';

import {
  assertCursorState,
  decodeListCursor,
  encodeListCursor,
  type CursorState,
  type CursorValue,
  type SortOrder,
} from '../cursor.js';
import { badRequest, notFound } from '../errors.js';
import {
  and,
  bindId,
  collectionLiteral,
  frag,
  jx,
  marks,
  type Frag,
  type SqlClient,
  type SqlStatement,
  type SqlValue,
} from '../sql.js';
import { readSnapshot, type ReadContext } from './context.js';
import { hiddenScoreFilter } from './preferences.js';
import { parseInstant, parseIsoDate } from './ranges.js';
import { idCandidates, RECORD_COLUMNS, recordOf, type RecordRow } from './records.js';
import { accessFingerprint, collectionCondition, projectRecord, withheldMeta } from './sharing.js';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

/** The query parameters a list endpoint understands, already shape-checked by the route. */
export interface ListParams {
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  order?: SortOrder | undefined;
  cursor?: string | undefined;
  /** Repeatable filters (`metric`), the single-valued ones (`deviceId`, `definition`, `kind`, `source`). */
  metric?: string[] | undefined;
  deviceId?: string | undefined;
  definition?: string | undefined;
  kind?: string | undefined;
  source?: string | undefined;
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

/** A stored record presented for a reader: projected through its access first, then shaped. */
function presentFor(
  def: ListResourceDef,
  record: RecordRow,
  ctx: ReadContext,
): Record<string, unknown> | null {
  const shared = projectRecord(record, ctx.access);
  return shared ? def.present(shared, ctx) : null;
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

/** The SQL expressions a resource is sorted by (the id follows them); its read index uses the same text. */
export function sortExpressions(def: Pick<ListResourceDef, 'sort'>): string[] {
  return def.sort.map((k) =>
    typeof k === 'string' ? jx(k) : `coalesce(${jx(k.key)}, ${Number(k.ifNull)})`,
  );
}

const bindSortValue = (value: CursorValue, isId: boolean): SqlValue =>
  isId ? bindId(value) : value;

/**
 * One page of a typed resource, keyset-paginated over `(sort keys…, id)` in
 * one direction. Records whose required sort keys are missing cannot be ordered and are
 * left out. Score hiding and the sharing rows run in SQL, so a page is never
 * short because of them and the row count reveals nothing; withheld embedded
 * fields are then set to null. `meta.withheld` names the groups this resource
 * can carry that `access` withholds (absent when nothing is).
 */
export async function listResource(
  client: SqlClient,
  def: ListResourceDef,
  params: ListParams,
  access: GroupAccess = FULL_ACCESS,
): Promise<ListPage> {
  const limit = limitOf(params);
  const order: SortOrder = params.order ?? 'desc';
  const conditions = rangeConditions(def, params);

  const sortExprs = sortExpressions(def);
  const requiredExprs = def.sort.flatMap((k) => (typeof k === 'string' ? [jx(k)] : []));

  const cursor =
    params.cursor === undefined
      ? null
      : decodeListCursor(params.cursor, def.name, order, def.sort.length + 1);
  const after = cursor?.keys ?? null;

  const cmp = order === 'asc' ? '>' : '<';
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const where = and(
    frag(`collection = ${collectionLiteral(def.collection)}`),
    ...requiredExprs.map((e) => frag(`${e} IS NOT NULL`)),
    ...conditions,
    ...(def.filters?.(params) ?? []),
    def.hideScores ? frag(hiddenScoreFilter(jx('metricKey'))) : undefined,
    collectionCondition(def.collection, access),
    after
      ? frag(
          `(${[...sortExprs, 'id'].join(', ')}) ${cmp} (${marks(after.length)})`,
          ...after.map((v, i) => bindSortValue(v, i === after.length - 1)),
        )
      : undefined,
    // Implied by the row value above, but SQLite seeks only on a plain range:
    // this bound starts a continuation at its position in the index instead of
    // walking every record before it.
    after
      ? frag(`${sortExprs[0]} ${cmp}= ?`, bindSortValue(after[0]!, after.length === 1))
      : undefined,
  );
  const select = [RECORD_COLUMNS, ...sortExprs.map((e, i) => `${e} AS s${i}`)].join(', ');
  const orderBy = [...sortExprs.map((_, i) => `s${i} ${dir}`), `id ${dir}`].join(', ');

  // The rows, the score visibility and the epoch come from one snapshot, so a
  // cursor is checked against the data it pages through.
  const { ctx, meta, results } = await readSnapshot(
    client,
    [
      {
        sql: `SELECT ${select} FROM records WHERE ${where.sql} ORDER BY ${orderBy} LIMIT ?`,
        args: [...where.args, limit + 1],
      },
    ],
    { timezones: def.timezones ?? false, access },
  );
  const state: CursorState = {
    epoch: meta.epoch,
    scoreHidden: ctx.scoreHidden,
    access: accessFingerprint(access),
  };
  if (cursor) assertCursorState(cursor, state);

  const rows = results[0] ?? [];
  const page = rows.slice(0, limit);
  const data: Record<string, unknown>[] = [];
  for (const row of page) {
    const presented = presentFor(def, recordOf(row), ctx);
    if (presented) data.push(presented);
  }
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? encodeListCursor(def.name, state, order, [
          ...def.sort.map((_, i) => last[`s${i}`] as CursorValue),
          last.id as CursorValue,
        ])
      : null;
  return {
    data,
    nextCursor,
    ...(def.extra?.(data, ctx, params) ?? {}),
    ...withheldMeta([def.collection], access),
  };
}

/** One record of a typed resource by its id (`404` when absent, hidden or withheld). */
export async function getResource(
  client: SqlClient,
  def: ListResourceDef,
  segment: string,
  access: GroupAccess = FULL_ACCESS,
): Promise<Record<string, unknown>> {
  if (!def.byId) throw notFound();
  const sharing = collectionCondition(def.collection, access);
  const { ctx, results } = await readSnapshot(
    client,
    [
      recordByIdStatement(def.collection, segment, def.byId.attachment, [
        def.hideScores ? frag(hiddenScoreFilter(jx('metricKey'))) : undefined,
        sharing,
      ]),
    ],
    { timezones: def.timezones ?? false, access },
  );
  const row = results[0]?.[0];
  const presented = row ? presentFor(def, recordOf(row), ctx) : null;
  if (!presented) throw notFound(`no ${def.name} record with id ${segment}`);
  return presented;
}

/** The statement reading a record by path segment id, with or without its attachment. */
export function recordByIdStatement(
  collection: string,
  segment: string,
  withAttachment: boolean,
  extraConditions: readonly (Frag | undefined)[] = [],
): SqlStatement {
  const ids = idCandidates(segment);
  const columns = withAttachment ? `${RECORD_COLUMNS}, attachment` : RECORD_COLUMNS;
  const where = and(
    frag(`collection = ${collectionLiteral(collection)}`),
    frag(`id IN (${marks(ids.length)})`, ...ids.map(bindId)),
    ...extraConditions,
  );
  return {
    sql: `SELECT ${columns} FROM records WHERE ${where.sql} ORDER BY typeof(id) = 'integer' DESC LIMIT 1`,
    args: where.args,
  };
}
