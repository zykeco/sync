import {
  DailyMetricsBatchAck,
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

export interface PushResult {
  written: { dailyMetrics: number; weeklyMetrics: number; sleepSessions: number };
  serverNowMs: number;
}

export type PushProgress =
  | { phase: 'pushing'; namespace: SyncNamespace; count: number }
  | { phase: 'pushed'; namespace: SyncNamespace; written: number };

interface NamespaceSpec {
  namespace: SyncNamespace;
  path: string;
  schema: TSchema;
}

const NAMESPACES: Record<SyncNamespace, NamespaceSpec> = {
  dailyMetrics: {
    namespace: 'dailyMetrics',
    path: '/v1/sync/daily-metrics/batch',
    schema: DailyMetricsBatchAck,
  },
  weeklyMetrics: {
    namespace: 'weeklyMetrics',
    path: '/v1/sync/weekly-metrics/batch',
    schema: WeeklyMetricsBatchAck,
  },
  sleepSessions: {
    namespace: 'sleepSessions',
    path: '/v1/sync/sleep-sessions/batch',
    schema: SleepSessionsBatchAck,
  },
};

interface BatchAckShape {
  written: number;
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
  const ack = (await fetchJson(spec.schema, fetchAdapter, {
    url: `${baseUrl}${spec.path}`,
    method: 'POST',
    bearer: credential,
    body: { rows },
    namespace: spec.namespace,
  })) as BatchAckShape;
  onProgress?.({ phase: 'pushed', namespace: spec.namespace, written: ack.written });
  return { namespace: spec.namespace, ack };
}

export async function pushAll(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
  data: SyncData,
  onProgress?: (event: PushProgress) => void,
): Promise<PushResult> {
  const tasks: Promise<{
    namespace: SyncNamespace;
    ack: { written: number; serverNowMs: number };
  }>[] = [];

  if (data.dailyMetrics && data.dailyMetrics.length > 0) {
    tasks.push(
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
    tasks.push(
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
    tasks.push(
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

  const settled = await Promise.allSettled(tasks);

  const written = { dailyMetrics: 0, weeklyMetrics: 0, sleepSessions: 0 };
  let serverNowMs = 0;
  const failures: SyncClientError[] = [];

  for (const r of settled) {
    if (r.status === 'fulfilled') {
      written[r.value.namespace] = r.value.ack.written;
      if (r.value.ack.serverNowMs > serverNowMs) serverNowMs = r.value.ack.serverNowMs;
    } else {
      const err = r.reason;
      failures.push(
        err instanceof SyncClientError
          ? err
          : new SyncClientError({ code: 'fetch_failed', message: String(err), cause: err }),
      );
    }
  }

  if (failures.length > 0) {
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

  return { written, serverNowMs };
}
