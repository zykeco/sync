import { DailyMetricsBatchAck } from '@zykeco/sync-protocol';

import { fetchJson, type FetchAdapter } from './http.js';

/**
 * Until the server exposes a dedicated `/v1/auth/verify` endpoint, we send an
 * empty write batch to confirm the credential round-trips. The server short-
 * circuits on `rows.length === 0` so no rows are written.
 */
export async function verifyCredential(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
): Promise<void> {
  await fetchJson(DailyMetricsBatchAck, fetchAdapter, {
    url: `${baseUrl}/v1/sync/daily-metrics/batch`,
    method: 'POST',
    bearer: credential,
    body: { rows: [] },
  });
}
