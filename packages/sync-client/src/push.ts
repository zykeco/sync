import {
  DailyMetricsBatchAck,
  DeletionsBatchAck,
  SleepSessionsBatchAck,
  WeeklyMetricsBatchAck,
  type DailyMetricWrite,
  type SleepSessionWrite,
  type WeeklyMetricWrite,
} from '@zykeco/sync-protocol';
import type { TSchema } from '@sinclair/typebox';

import { fetchJson, type FetchAdapter } from './http.js';
import { SyncClientError, type SyncNamespace } from './errors.js';

export interface SyncData {
  dailyMetrics?: DailyMetricWrite[];
  weeklyMetrics?: WeeklyMetricWrite[];
  sleepSessions?: SleepSessionWrite[];
}

export interface SyncDeletions {
  dailyMetrics?: number[];
  weeklyMetrics?: number[];
  sleepSessions?: number[];
}

export interface PushResult {
  stored: { dailyMetrics: number[]; weeklyMetrics: number[]; sleepSessions: number[] };
  deleted: { dailyMetrics: number[]; weeklyMetrics: number[]; sleepSessions: number[] };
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
};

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
    stored: { dailyMetrics: [], weeklyMetrics: [], sleepSessions: [] },
    deleted: { dailyMetrics: [], weeklyMetrics: [], sleepSessions: [] },
    serverNowMs: 0,
  };

  // Phase 1: deletions (run first, in parallel across namespaces).
  const deleteTasks: Promise<{ namespace: SyncNamespace; ack: DeleteAckShape }>[] = [];
  for (const ns of ['dailyMetrics', 'weeklyMetrics', 'sleepSessions'] as const) {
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
  if (data.dailyMetrics && data.dailyMetrics.length > 0) {
    pushTasks.push(
      pushOne(
        fetchAdapter,
        baseUrl,
        credential,
        NAMESPACES.dailyMetrics,
        data.dailyMetrics,
        onProgress,
      ),
    );
  }
  if (data.weeklyMetrics && data.weeklyMetrics.length > 0) {
    pushTasks.push(
      pushOne(
        fetchAdapter,
        baseUrl,
        credential,
        NAMESPACES.weeklyMetrics,
        data.weeklyMetrics,
        onProgress,
      ),
    );
  }
  if (data.sleepSessions && data.sleepSessions.length > 0) {
    pushTasks.push(
      pushOne(
        fetchAdapter,
        baseUrl,
        credential,
        NAMESPACES.sleepSessions,
        data.sleepSessions,
        onProgress,
      ),
    );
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
