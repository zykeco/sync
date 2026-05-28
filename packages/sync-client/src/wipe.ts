import { WIPE_CONFIRM_TOKEN, WipeAck } from '@zykeco/sync-protocol';

import { fetchJson, type FetchAdapter } from './http.js';

export interface WipeResult {
  wiped: {
    dailyMetrics: number;
    weeklyMetrics: number;
    sleepSessions: number;
    userTimezones: number;
    userProfile: number;
    dailyStressBurden: number;
    heartRateMinute: number;
    hrZoneHistory: number;
    activities: number;
    activityHeartRate: number;
  };
  serverNowMs: number;
}

export async function wipeAll(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
): Promise<WipeResult> {
  const ack = await fetchJson(WipeAck, fetchAdapter, {
    url: `${baseUrl}/v1/sync/wipe`,
    method: 'POST',
    bearer: credential,
    body: { confirm: WIPE_CONFIRM_TOKEN },
  });
  return ack as WipeResult;
}
