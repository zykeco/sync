import { Value } from '@sinclair/typebox/value';
import type { TSchema, Static } from '@sinclair/typebox';
import type { Context } from 'hono';

export async function parseJsonBody<T extends TSchema>(
  c: Context,
  schema: T,
): Promise<Static<T> | Response> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ code: 'bad_request', message: 'invalid JSON body' }, 400);
  }
  if (!Value.Check(schema, body)) {
    const first = [...Value.Errors(schema, body)][0];
    const message = first ? `${first.path} ${first.message}`.trim() : 'invalid request body';
    return c.json({ code: 'bad_request', message }, 400);
  }
  return body as Static<T>;
}

export function parseSinceLimit(
  c: Context,
  defaultLimit = 500,
  maxLimit = 5000,
):
  | {
      sinceMs: number;
      limit: number;
    }
  | Response {
  const sinceRaw = c.req.query('since') ?? '0';
  const limitRaw = c.req.query('limit') ?? String(defaultLimit);
  const sinceMs = Number(sinceRaw);
  const limit = Number(limitRaw);
  if (!Number.isFinite(sinceMs) || sinceMs < 0) {
    return c.json({ code: 'bad_request', message: 'invalid `since`' }, 400);
  }
  if (!Number.isInteger(limit) || limit <= 0 || limit > maxLimit) {
    return c.json({ code: 'bad_request', message: `\`limit\` must be 1..${maxLimit}` }, 400);
  }
  return { sinceMs, limit };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseRange(
  c: Context,
  maxLimit = 10_000,
):
  | {
      fromIso: string;
      toIso: string;
      limit: number;
    }
  | Response {
  const fromIso = c.req.query('from');
  const toIso = c.req.query('to');
  if (!fromIso || !ISO_DATE_RE.test(fromIso)) {
    return c.json({ code: 'bad_request', message: 'invalid `from` (YYYY-MM-DD)' }, 400);
  }
  if (!toIso || !ISO_DATE_RE.test(toIso)) {
    return c.json({ code: 'bad_request', message: 'invalid `to` (YYYY-MM-DD)' }, 400);
  }
  const limitRaw = c.req.query('limit');
  const limit = limitRaw === undefined ? maxLimit : Number(limitRaw);
  if (!Number.isInteger(limit) || limit <= 0 || limit > maxLimit) {
    return c.json({ code: 'bad_request', message: `\`limit\` must be 1..${maxLimit}` }, 400);
  }
  return { fromIso, toIso, limit };
}
