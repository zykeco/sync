import {
  ActivitiesBatchAck,
  ActivityHeartRatesBatchAck,
  DailyMetricsBatchAck,
  DailyStressBurdensBatchAck,
  DeletionsBatchAck,
  HeartRateMinutesBatchAck,
  HrZoneHistoriesBatchAck,
  SleepSessionsBatchAck,
  UserProfilesBatchAck,
  UserTimezonesBatchAck,
  WeeklyMetricsBatchAck,
  type ActivityHeartRateWrite,
  type ActivityWrite,
  type DailyMetricWrite,
  type DailyStressBurdenWrite,
  type HeartRateMinuteWrite,
  type HrZoneHistoryWrite,
  type SleepSessionWrite,
  type UserProfileWrite,
  type UserTimezoneWrite,
  type WeeklyMetricWrite,
} from '@zykeco/sync-protocol';
import type { TSchema } from '@sinclair/typebox';

import { fetchJson, type FetchAdapter } from './http.js';
import { SyncClientError, type SyncNamespace } from './errors.js';

export interface SyncData {
  dailyMetrics?: DailyMetricWrite[];
  weeklyMetrics?: WeeklyMetricWrite[];
  sleepSessions?: SleepSessionWrite[];
  userTimezones?: UserTimezoneWrite[];
  userProfile?: UserProfileWrite[];
  dailyStressBurden?: DailyStressBurdenWrite[];
  heartRateMinute?: HeartRateMinuteWrite[];
  hrZoneHistory?: HrZoneHistoryWrite[];
  activities?: ActivityWrite[];
  activityHeartRate?: ActivityHeartRateWrite[];
}

export interface SyncDeletions {
  dailyMetrics?: number[];
  weeklyMetrics?: number[];
  sleepSessions?: number[];
  userTimezones?: number[];
  userProfile?: number[];
  dailyStressBurden?: number[];
  heartRateMinute?: number[];
  hrZoneHistory?: number[];
  activities?: number[];
  activityHeartRate?: number[];
}

export interface PushResult {
  stored: Record<SyncNamespace, number[]>;
  deleted: Record<SyncNamespace, number[]>;
  serverNowMs: number;
}

export type PushProgress =
  | { phase: 'deleting'; namespace: SyncNamespace; count: number }
  | { phase: 'deleted'; namespace: SyncNamespace; deleted: number }
  | { phase: 'pushing'; namespace: SyncNamespace; count: number }
  | { phase: 'pushed'; namespace: SyncNamespace; stored: number };

interface NamespaceSpec {
  namespace: SyncNamespace;
  batchPath: string;
  deletePath: string;
  batchSchema: TSchema;
}

const NAMESPACES: Record<SyncNamespace, NamespaceSpec> = {
  dailyMetrics: {
    namespace: 'dailyMetrics',
    batchPath: '/v1/sync/daily-metrics/batch',
    deletePath: '/v1/sync/daily-metrics/delete',
    batchSchema: DailyMetricsBatchAck,
  },
  weeklyMetrics: {
    namespace: 'weeklyMetrics',
    batchPath: '/v1/sync/weekly-metrics/batch',
    deletePath: '/v1/sync/weekly-metrics/delete',
    batchSchema: WeeklyMetricsBatchAck,
  },
  sleepSessions: {
    namespace: 'sleepSessions',
    batchPath: '/v1/sync/sleep-sessions/batch',
    deletePath: '/v1/sync/sleep-sessions/delete',
    batchSchema: SleepSessionsBatchAck,
  },
  userTimezones: {
    namespace: 'userTimezones',
    batchPath: '/v1/sync/user-timezones/batch',
    deletePath: '/v1/sync/user-timezones/delete',
    batchSchema: UserTimezonesBatchAck,
  },
  userProfile: {
    namespace: 'userProfile',
    batchPath: '/v1/sync/user-profile/batch',
    deletePath: '/v1/sync/user-profile/delete',
    batchSchema: UserProfilesBatchAck,
  },
  dailyStressBurden: {
    namespace: 'dailyStressBurden',
    batchPath: '/v1/sync/daily-stress-burden/batch',
    deletePath: '/v1/sync/daily-stress-burden/delete',
    batchSchema: DailyStressBurdensBatchAck,
  },
  heartRateMinute: {
    namespace: 'heartRateMinute',
    batchPath: '/v1/sync/heart-rate-minute/batch',
    deletePath: '/v1/sync/heart-rate-minute/delete',
    batchSchema: HeartRateMinutesBatchAck,
  },
  hrZoneHistory: {
    namespace: 'hrZoneHistory',
    batchPath: '/v1/sync/hr-zone-history/batch',
    deletePath: '/v1/sync/hr-zone-history/delete',
    batchSchema: HrZoneHistoriesBatchAck,
  },
  activities: {
    namespace: 'activities',
    batchPath: '/v1/sync/activities/batch',
    deletePath: '/v1/sync/activities/delete',
    batchSchema: ActivitiesBatchAck,
  },
  activityHeartRate: {
    namespace: 'activityHeartRate',
    batchPath: '/v1/sync/activity-heart-rate/batch',
    deletePath: '/v1/sync/activity-heart-rate/delete',
    batchSchema: ActivityHeartRatesBatchAck,
  },
};

const ALL_NAMESPACES: readonly SyncNamespace[] = [
  'dailyMetrics',
  'weeklyMetrics',
  'sleepSessions',
  'userTimezones',
  'userProfile',
  'dailyStressBurden',
  'heartRateMinute',
  'hrZoneHistory',
  'activities',
  'activityHeartRate',
];

function emptyIdMap(): Record<SyncNamespace, number[]> {
  return {
    dailyMetrics: [],
    weeklyMetrics: [],
    sleepSessions: [],
    userTimezones: [],
    userProfile: [],
    dailyStressBurden: [],
    heartRateMinute: [],
    hrZoneHistory: [],
    activities: [],
    activityHeartRate: [],
  };
}

interface BatchAckShape {
  stored: number[];
  serverNowMs: number;
}

interface DeleteAckShape {
  deleted: number[];
  serverNowMs: number;
}

async function pushOne(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
  spec: NamespaceSpec,
  rows: unknown[],
  onProgress?: (event: PushProgress) => void,
): Promise<{ namespace: SyncNamespace; ack: BatchAckShape }> {
  onProgress?.({ phase: 'pushing', namespace: spec.namespace, count: rows.length });
  const ack = (await fetchJson(spec.batchSchema, fetchAdapter, {
    url: `${baseUrl}${spec.batchPath}`,
    method: 'POST',
    bearer: credential,
    body: { rows },
    namespace: spec.namespace,
  })) as BatchAckShape;
  onProgress?.({ phase: 'pushed', namespace: spec.namespace, stored: ack.stored.length });
  return { namespace: spec.namespace, ack };
}

async function deleteOne(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
  spec: NamespaceSpec,
  ids: number[],
  onProgress?: (event: PushProgress) => void,
): Promise<{ namespace: SyncNamespace; ack: DeleteAckShape }> {
  onProgress?.({ phase: 'deleting', namespace: spec.namespace, count: ids.length });
  const ack = (await fetchJson(DeletionsBatchAck, fetchAdapter, {
    url: `${baseUrl}${spec.deletePath}`,
    method: 'POST',
    bearer: credential,
    body: { ids },
    namespace: spec.namespace,
  })) as DeleteAckShape;
  onProgress?.({ phase: 'deleted', namespace: spec.namespace, deleted: ack.deleted.length });
  return { namespace: spec.namespace, ack };
}

function collectFailures(
  settled: PromiseSettledResult<{ namespace: SyncNamespace; ack: { serverNowMs: number } }>[],
): SyncClientError[] {
  const failures: SyncClientError[] = [];
  for (const r of settled) {
    if (r.status === 'rejected') {
      const err = r.reason;
      failures.push(
        err instanceof SyncClientError
          ? err
          : new SyncClientError({ code: 'fetch_failed', message: String(err), cause: err }),
      );
    }
  }
  return failures;
}

function throwIfFailures(failures: SyncClientError[]): void {
  if (failures.length === 0) return;
  const namespaces = failures.map((f) => f.namespace ?? 'unknown').join(', ');
  const first = failures[0]!;
  throw new SyncClientError({
    code: first.code,
    message: `Sync failed for: ${namespaces} — ${first.message}`,
    ...(first.status !== undefined ? { status: first.status } : {}),
    ...(first.namespace !== undefined ? { namespace: first.namespace } : {}),
    cause: first,
  });
}

export async function pushAll(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
  data: SyncData,
  deletions: SyncDeletions,
  onProgress?: (event: PushProgress) => void,
): Promise<PushResult> {
  const result: PushResult = {
    stored: emptyIdMap(),
    deleted: emptyIdMap(),
    serverNowMs: 0,
  };

  // Phase 1: deletions (run first, in parallel across namespaces).
  const deleteTasks: Promise<{ namespace: SyncNamespace; ack: DeleteAckShape }>[] = [];
  for (const ns of ALL_NAMESPACES) {
    const ids = deletions[ns];
    if (ids && ids.length > 0) {
      deleteTasks.push(
        deleteOne(fetchAdapter, baseUrl, credential, NAMESPACES[ns], ids, onProgress),
      );
    }
  }
  if (deleteTasks.length > 0) {
    const settled = await Promise.allSettled(deleteTasks);
    throwIfFailures(collectFailures(settled));
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        result.deleted[r.value.namespace] = r.value.ack.deleted;
        if (r.value.ack.serverNowMs > result.serverNowMs)
          result.serverNowMs = r.value.ack.serverNowMs;
      }
    }
  }

  // Phase 2: upserts (in parallel across namespaces).
  const pushTasks: Promise<{ namespace: SyncNamespace; ack: BatchAckShape }>[] = [];
  for (const ns of ALL_NAMESPACES) {
    const rows = data[ns];
    if (rows && rows.length > 0) {
      pushTasks.push(pushOne(fetchAdapter, baseUrl, credential, NAMESPACES[ns], rows, onProgress));
    }
  }

  if (pushTasks.length > 0) {
    const settled = await Promise.allSettled(pushTasks);
    throwIfFailures(collectFailures(settled));
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        result.stored[r.value.namespace] = r.value.ack.stored;
        if (r.value.ack.serverNowMs > result.serverNowMs)
          result.serverNowMs = r.value.ack.serverNowMs;
      }
    }
  }

  return result;
}
