import { Value } from '@sinclair/typebox/value';
import type { TSchema, Static } from '@sinclair/typebox';

import { SyncClientError, mapHttpStatus, type SyncNamespace } from './errors.js';

export type FetchAdapter = typeof globalThis.fetch;

export interface HttpRequestOptions {
  url: string;
  method?: 'GET' | 'POST';
  bearer?: string;
  body?: unknown;
  namespace?: SyncNamespace;
}

export async function fetchJson<T extends TSchema>(
  schema: T,
  fetchAdapter: FetchAdapter,
  opts: HttpRequestOptions,
): Promise<Static<T>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    const init: RequestInit = { method: opts.method ?? 'GET', headers };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    res = await fetchAdapter(opts.url, init);
  } catch (cause) {
    throw new SyncClientError({
      code: 'fetch_failed',
      message: `Network request to ${opts.url} failed`,
      ...(opts.namespace !== undefined ? { namespace: opts.namespace } : {}),
      cause,
    });
  }

  if (!res.ok) {
    let detail = '';
    try {
      detail = await res.text();
    } catch {
      // ignore
    }
    throw new SyncClientError({
      code: mapHttpStatus(res.status),
      message: `${opts.method ?? 'GET'} ${opts.url} → ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`,
      status: res.status,
      ...(opts.namespace !== undefined ? { namespace: opts.namespace } : {}),
    });
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch (cause) {
    throw new SyncClientError({
      code: 'server_error',
      message: `Response from ${opts.url} was not valid JSON`,
      status: res.status,
      ...(opts.namespace !== undefined ? { namespace: opts.namespace } : {}),
      cause,
    });
  }

  if (!Value.Check(schema, json)) {
    const first = [...Value.Errors(schema, json)][0];
    throw new SyncClientError({
      code: 'server_error',
      message: `Response from ${opts.url} failed schema validation${first ? `: ${first.path} ${first.message}` : ''}`,
      status: res.status,
      ...(opts.namespace !== undefined ? { namespace: opts.namespace } : {}),
    });
  }
  return json as Static<T>;
}
