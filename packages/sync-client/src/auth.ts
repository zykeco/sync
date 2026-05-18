import { DailyMetricsListResponse } from '@zykeco/sync-protocol';

import { fetchJson, type FetchAdapter } from './http.js';

/**
 * Until the server exposes a dedicated `/v1/auth/verify` endpoint, we ping a
 * cheap read endpoint to confirm the credential round-trips.
 */
export async function verifyCredential(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
): Promise<void> {
  const since = Date.now();
  await fetchJson(DailyMetricsListResponse, fetchAdapter, {
    url: `${baseUrl}/v1/sync/daily-metrics?since=${since}&limit=1`,
    method: 'GET',
    bearer: credential,
  });
}
