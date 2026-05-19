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
