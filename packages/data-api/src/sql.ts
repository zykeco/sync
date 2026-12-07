/**
 * The only thing the data API needs from a store: a libsql-style `batch` that
 * runs its statements in one read transaction. A `@libsql/client` `Client`
 * (`db.$client` of a Drizzle libsql database) satisfies it as is.
 *
 * Deliberately not a Drizzle type: the servers pin their own drizzle-orm and
 * libsql versions and declare their own `records` table objects, and a shared
 * Drizzle type would tie all of them together. Every multi-statement read runs
 * as one `batch(..., 'read')`, never as an interactive transaction (those
 * detach a `file:` connection in libsql).
 */
export type SqlValue = null | string | number | bigint | ArrayBuffer | Uint8Array;

export interface SqlStatement {
  sql: string;
  args: SqlValue[];
}

export type SqlRow = Record<string, unknown>;

export interface SqlResultSet {
  rows: ArrayLike<SqlRow>;
}

export interface SqlClient {
  batch(statements: SqlStatement[], mode: 'read'): Promise<SqlResultSet[]>;
}

/** A piece of SQL with its bound arguments. */
export interface Frag {
  sql: string;
  args: SqlValue[];
}

export const frag = (sql: string, ...args: SqlValue[]): Frag => ({ sql, args });

/** Join fragments with a separator. */
export function join(parts: readonly Frag[], separator: string): Frag {
  return {
    sql: parts.map((p) => p.sql).join(separator),
    args: parts.flatMap((p) => p.args),
  };
}

/** AND of the given conditions (`1` when there are none). */
export function and(...parts: (Frag | undefined | null | false)[]): Frag {
  const defined = parts.filter((p): p is Frag => !!p);
  if (defined.length === 0) return frag('1');
  return join(
    defined.map((p) => ({ sql: `(${p.sql})`, args: p.args })),
    ' AND ',
  );
}

const JSON_KEY = /^[A-Za-z0-9_]+$/;

/**
 * `json_extract(payload, '$.key')` with the path inlined as a literal: SQLite
 * matches an expression index only against a literal path, and the key is
 * restricted to `[A-Za-z0-9_]`, so it can carry neither quotes nor a path.
 */
export function jx(key: string, column = 'payload'): string {
  if (!JSON_KEY.test(key)) throw new Error(`invalid json key: ${key}`);
  return `json_extract(${column}, '$.${key}')`;
}

/**
 * A collection name as a SQL string literal. Queries name their collection as
 * a literal, not a bound argument: SQLite uses a partial index
 * (`WHERE collection = 'daily_metrics'`) only when it can prove the query's
 * WHERE implies the index's, which a `?` never does.
 */
export function collectionLiteral(collection: string): string {
  if (!/^[a-z0-9_]+$/.test(collection)) throw new Error(`invalid collection: ${collection}`);
  return `'${collection}'`;
}

export function isJsonKey(key: string): boolean {
  return JSON_KEY.test(key);
}

/** `?, ?, ?` for `n` arguments. */
export const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/**
 * Bind a record id: integers as BigInt, so a comparison against an INTEGER id
 * never goes through REAL.
 */
export function bindId(id: number | string): SqlValue {
  return typeof id === 'number' ? BigInt(id) : id;
}

/** Rows of a result set as an array. */
export function rowsOf(result: SqlResultSet | undefined): SqlRow[] {
  return result ? Array.from(result.rows) : [];
}

/** A record id as stored: integers come back as numbers (or BigInt), strings as strings. */
export function idOf(value: unknown): number | string {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number' || typeof value === 'string') return value;
  throw new Error(`unexpected record id: ${String(value)}`);
}

/** A JSON column (text) parsed, or null. */
export function parseJsonColumn(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function numberOf(value: unknown): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return 0;
}
