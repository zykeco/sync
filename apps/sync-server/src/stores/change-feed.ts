import { CHANGE_FEED_PRUNE_TOMBSTONES, TOMBSTONE_RETENTION_MS } from '@zykeco/server-core';

import type { Db } from '../db/client.js';

/** How often the running server prunes the change feed tombstones. */
export const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Drops the change feed tombstones deleted before `cutoffMs` (default: older
 * than the 90-day retention) and records the highest pruned sequence, so a
 * reader of `/v1/data/changes` with an older cursor learns it must start over.
 * One write batch, as `CHANGE_FEED_PRUNE_TOMBSTONES` requires.
 */
export async function pruneTombstones(
  db: Db,
  cutoffMs: number = Date.now() - TOMBSTONE_RETENTION_MS,
): Promise<void> {
  await db.$client.batch(
    CHANGE_FEED_PRUNE_TOMBSTONES.map((sql) => ({ sql, args: [cutoffMs] })),
    'write',
  );
}
