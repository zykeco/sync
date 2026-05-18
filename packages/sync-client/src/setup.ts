import { Type } from '@sinclair/typebox';

import { fetchJson, type FetchAdapter } from './http.js';
import { SyncClientError } from './errors.js';

const HealthResponse = Type.Object({ ok: Type.Boolean() });

export async function verifyServer(fetchAdapter: FetchAdapter, baseUrl: string): Promise<void> {
  const body = await fetchJson(HealthResponse, fetchAdapter, {
    url: `${baseUrl}/v1/health`,
    method: 'GET',
  });
  if (!body.ok) {
    throw new SyncClientError({
      code: 'server_unreachable',
      message: `Server at ${baseUrl} reported not-ok`,
    });
  }
}
