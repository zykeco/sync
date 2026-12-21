import { RECORD_ID_MAX_LENGTH } from '@zykeco/sync-protocol';

import { ApiError, badRequest } from './errors.js';

/** A sort key component as JSON keeps it: the id's type survives the round trip. */
export type CursorValue = string | number;

export type SortOrder = 'asc' | 'desc';

/**
 * What a cursor was issued against. A cursor only continues the same view of
 * the data: the same store epoch (no wipe since), the same Ready Score
 * visibility and the same sharing access. Hiding or showing the score, a
 * sharing change and a scope change all change which records a reader may
 * see, and a feed cursor cannot replay records it skipped or withdraw records
 * it delivered, so each of them expires the cursor and the reader starts over
 * from a fresh read.
 */
export interface CursorState {
  epoch: number;
  scoreHidden: boolean;
  /**
   * The reader's effective sharing access, as a fingerprint (`*` or absent:
   * everything). A change of the user's sharing or of the credential's scopes
   * changes which records a reader may see, so it expires the cursor too.
   */
  access?: string | undefined;
}

interface ListCursor {
  t: 'list';
  /** The resource the cursor belongs to. */
  r: string;
  e: number;
  h: 0 | 1;
  /** The access fingerprint; absent for full access (and in every cursor issued before sharing). */
  a?: string;
  o: SortOrder;
  k: CursorValue[];
}

interface FeedCursor {
  t: 'feed';
  e: number;
  h: 0 | 1;
  a?: string;
  s: number;
}

function encode(value: ListCursor | FeedCursor): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decode(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw badRequest('invalid cursor');
}

const isSortValue = (v: unknown): v is CursorValue =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

/** A record id as the store holds them: a non-negative safe integer or a 1..128 character string. */
const isRecordId = (v: unknown): v is CursorValue =>
  (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) ||
  (typeof v === 'string' && v.length >= 1 && v.length <= RECORD_ID_MAX_LENGTH);

const isFlag = (v: unknown): v is 0 | 1 => v === 0 || v === 1;

const FULL = '*';

/** The `a` field of a cursor: only a restricted access is written, so full-access cursors keep their old shape. */
const accessField = (state: CursorState): { a?: string } =>
  state.access === undefined || state.access === FULL ? {} : { a: state.access };

/** The access a decoded cursor was issued for; `null` for a malformed field. */
function accessOf(c: Record<string, unknown>): string | null {
  if (c.a === undefined) return FULL;
  return typeof c.a === 'string' && c.a.length <= 256 ? c.a : null;
}

export const cursorExpired = (): ApiError =>
  new ApiError(
    410,
    'cursor_expired',
    'the cursor is no longer valid: the data or its visibility changed since; read again without a cursor',
  );

export function encodeListCursor(
  resource: string,
  state: CursorState,
  order: SortOrder,
  keys: CursorValue[],
): string {
  return encode({
    t: 'list',
    r: resource,
    e: state.epoch,
    h: state.scoreHidden ? 1 : 0,
    ...accessField(state),
    o: order,
    k: keys,
  });
}

/**
 * The state and sort key a list cursor continues after. Answers `400` for a
 * cursor of another resource, order or shape; the last key is the record id.
 * Check the state with {@link assertCursorState} against the snapshot the page
 * is read from.
 */
export function decodeListCursor(
  raw: string,
  resource: string,
  order: SortOrder,
  keyCount: number,
): CursorState & { keys: CursorValue[] } {
  const c = decode(raw);
  const keys = c.k;
  const access = accessOf(c);
  if (
    access === null ||
    c.t !== 'list' ||
    c.r !== resource ||
    typeof c.e !== 'number' ||
    !isFlag(c.h) ||
    !Array.isArray(keys) ||
    keys.length !== keyCount ||
    !keys.slice(0, -1).every(isSortValue) ||
    !isRecordId(keys.at(-1))
  ) {
    throw badRequest('invalid cursor');
  }
  if (c.o !== order) throw badRequest('the cursor was issued for the other sort order');
  return { epoch: c.e, scoreHidden: c.h === 1, access, keys: keys as CursorValue[] };
}

/** `410 cursor_expired` unless the cursor was issued against the current state. */
export function assertCursorState(cursor: CursorState, current: CursorState): void {
  if (
    cursor.epoch !== current.epoch ||
    cursor.scoreHidden !== current.scoreHidden ||
    (cursor.access ?? FULL) !== (current.access ?? FULL)
  ) {
    throw cursorExpired();
  }
}

export function encodeFeedCursor(state: CursorState, seq: number): string {
  return encode({
    t: 'feed',
    e: state.epoch,
    h: state.scoreHidden ? 1 : 0,
    ...accessField(state),
    s: seq,
  });
}

/** The parsed change feed cursor; the state and watermark checks run against the snapshot. */
export function decodeFeedCursor(raw: string): CursorState & { seq: number } {
  const c = decode(raw);
  const access = accessOf(c);
  if (
    access === null ||
    c.t !== 'feed' ||
    typeof c.e !== 'number' ||
    !isFlag(c.h) ||
    typeof c.s !== 'number' ||
    !Number.isSafeInteger(c.s) ||
    c.s < 0
  ) {
    throw badRequest('invalid cursor');
  }
  return { epoch: c.e, scoreHidden: c.h === 1, access, seq: c.s };
}
