import { badRequest, ApiError } from './errors.js';

/** A sort key component as JSON keeps it: the id's type survives the round trip. */
export type CursorValue = string | number;

export type SortOrder = 'asc' | 'desc';

interface ListCursor {
  t: 'list';
  /** The resource the cursor belongs to. */
  r: string;
  e: number;
  o: SortOrder;
  k: CursorValue[];
}

interface FeedCursor {
  t: 'feed';
  e: number;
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

const isCursorValue = (v: unknown): v is CursorValue =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

const cursorExpired = (): ApiError =>
  new ApiError(
    410,
    'cursor_expired',
    'the cursor is no longer valid: the data was deleted since; read again without a cursor',
  );

export function encodeListCursor(
  resource: string,
  epoch: number,
  order: SortOrder,
  keys: CursorValue[],
): string {
  return encode({ t: 'list', r: resource, e: epoch, o: order, k: keys });
}

/**
 * The epoch and sort key a list cursor continues after. Answers `400` for a
 * cursor of another resource, order or shape. The epoch is checked with
 * {@link assertCursorEpoch} against the snapshot the page is read from.
 */
export function decodeListCursor(
  raw: string,
  resource: string,
  order: SortOrder,
  keyCount: number,
): { epoch: number; keys: CursorValue[] } {
  const c = decode(raw);
  if (
    c.t !== 'list' ||
    c.r !== resource ||
    typeof c.e !== 'number' ||
    !Array.isArray(c.k) ||
    c.k.length !== keyCount ||
    !c.k.every(isCursorValue)
  ) {
    throw badRequest('invalid cursor');
  }
  if (c.o !== order) throw badRequest('the cursor was issued for the other sort order');
  return { epoch: c.e, keys: c.k as CursorValue[] };
}

/** `410 cursor_expired` for a cursor of an earlier store epoch (the data was wiped since). */
export function assertCursorEpoch(cursorEpoch: number, epoch: number): void {
  if (cursorEpoch !== epoch) throw cursorExpired();
}

export function encodeFeedCursor(epoch: number, seq: number): string {
  return encode({ t: 'feed', e: epoch, s: seq });
}

/** The parsed change feed cursor; the epoch and watermark checks run against the snapshot. */
export function decodeFeedCursor(raw: string): { epoch: number; seq: number } {
  const c = decode(raw);
  if (
    c.t !== 'feed' ||
    typeof c.e !== 'number' ||
    typeof c.s !== 'number' ||
    !Number.isSafeInteger(c.s) ||
    c.s < 0
  ) {
    throw badRequest('invalid cursor');
  }
  return { epoch: c.e, seq: c.s };
}

export { cursorExpired };
