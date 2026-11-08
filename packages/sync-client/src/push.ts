import {
  DeletionsBatchAck,
  RecordsBatchAck,
  type RecordId,
  type RecordWrite,
} from '@zykeco/sync-protocol';

import { fetchJson, type FetchAdapter } from './http.js';
import { SyncClientError } from './errors.js';

/**
 * Records to upsert, keyed by collection name (e.g. `daily_metrics`,
 * `activities`). Each value is a batch of generic record envelopes; the domain
 * shape lives entirely inside each record's `payload` (and optional
 * `attachment`), so adding a collection or a field needs no client change.
 */
export type SyncData = Record<string, RecordWrite[]>;

/** Record ids to hard-delete, keyed by collection name. Executed before upserts. */
export type SyncDeletions = Record<string, RecordId[]>;

export interface PushResult {
  stored: Record<string, RecordId[]>;
  deleted: Record<string, RecordId[]>;
  serverNowMs: number;
}

export type PushProgress =
  | { phase: 'deleting'; collection: string; count: number }
  | { phase: 'deleted'; collection: string; deleted: number }
  | { phase: 'pushing'; collection: string; count: number }
  | { phase: 'pushed'; collection: string; stored: number };

interface BatchAckShape {
  stored: RecordId[];
  serverNowMs: number;
}

interface DeleteAckShape {
  deleted: RecordId[];
  serverNowMs: number;
}

async function pushOne(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
  collection: string,
  rows: RecordWrite[],
  onProgress?: (event: PushProgress) => void,
): Promise<{ collection: string; ack: BatchAckShape }> {
  onProgress?.({ phase: 'pushing', collection, count: rows.length });
  const ack = (await fetchJson(RecordsBatchAck, fetchAdapter, {
    url: `${baseUrl}/v1/sync/${collection}/batch`,
    method: 'POST',
    bearer: credential,
    body: { rows },
    namespace: collection,
  })) as BatchAckShape;
  onProgress?.({ phase: 'pushed', collection, stored: ack.stored.length });
  return { collection, ack };
}

async function deleteOne(
  fetchAdapter: FetchAdapter,
  baseUrl: string,
  credential: string,
  collection: string,
  ids: RecordId[],
  onProgress?: (event: PushProgress) => void,
): Promise<{ collection: string; ack: DeleteAckShape }> {
  onProgress?.({ phase: 'deleting', collection, count: ids.length });
  const ack = (await fetchJson(DeletionsBatchAck, fetchAdapter, {
    url: `${baseUrl}/v1/sync/${collection}/delete`,
    method: 'POST',
    bearer: credential,
    body: { ids },
    namespace: collection,
  })) as DeleteAckShape;
  onProgress?.({ phase: 'deleted', collection, deleted: ack.deleted.length });
  return { collection, ack };
}

function collectFailures(
  settled: PromiseSettledResult<{ collection: string; ack: { serverNowMs: number } }>[],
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
  const collections = failures.map((f) => f.namespace ?? 'unknown').join(', ');
  const first = failures[0]!;
  throw new SyncClientError({
    code: first.code,
    message: `Sync failed for: ${collections} — ${first.message}`,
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
  const result: PushResult = { stored: {}, deleted: {}, serverNowMs: 0 };

  // Phase 1: deletions (run first, in parallel across collections).
  const deleteTasks = Object.entries(deletions)
    .filter(([, ids]) => ids && ids.length > 0)
    .map(([collection, ids]) =>
      deleteOne(fetchAdapter, baseUrl, credential, collection, ids, onProgress),
    );
  if (deleteTasks.length > 0) {
    const settled = await Promise.allSettled(deleteTasks);
    throwIfFailures(collectFailures(settled));
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        result.deleted[r.value.collection] = r.value.ack.deleted;
        if (r.value.ack.serverNowMs > result.serverNowMs)
          result.serverNowMs = r.value.ack.serverNowMs;
      }
    }
  }

  // Phase 2: upserts (in parallel across collections).
  const pushTasks = Object.entries(data)
    .filter(([, rows]) => rows && rows.length > 0)
    .map(([collection, rows]) =>
      pushOne(fetchAdapter, baseUrl, credential, collection, rows, onProgress),
    );
  if (pushTasks.length > 0) {
    const settled = await Promise.allSettled(pushTasks);
    throwIfFailures(collectFailures(settled));
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        result.stored[r.value.collection] = r.value.ack.stored;
        if (r.value.ack.serverNowMs > result.serverNowMs)
          result.serverNowMs = r.value.ack.serverNowMs;
      }
    }
  }

  return result;
}
