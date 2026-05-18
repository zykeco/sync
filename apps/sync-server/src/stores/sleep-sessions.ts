import type {
  SleepSessionsListOptions,
  SleepSessionsRangeOptions,
  SleepSessionsStore,
} from '@zykeco/server-core';
import type { SleepSessionRow, SleepSessionWrite } from '@zykeco/sync-protocol';
import { and, asc, between, gt, isNull, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { sleepSessions } from '../db/schema.js';

type Row = typeof sleepSessions.$inferSelect;

function rowToWire(r: Row): SleepSessionRow {
  const out: SleepSessionRow = {
    id: r.id,
    isoDate: r.isoDate,
    updatedAtMs: r.updatedAtMs,
    payloadVersion: r.payloadVersion,
    payload: (r.payload as Record<string, unknown>) ?? {},
    receivedAtMs: r.receivedAtMs,
  };
  if (r.deletedAtMs !== null) out.deletedAtMs = r.deletedAtMs;
  return out;
}

export function createSleepSessionsStore(db: Db): SleepSessionsStore {
  return {
    async upsertBatch(rows: readonly SleepSessionWrite[], serverNowMs: number): Promise<number> {
      if (rows.length === 0) return 0;
      const values = rows.map((r) => ({
        id: r.id,
        isoDate: r.isoDate,
        updatedAtMs: r.updatedAtMs,
        deletedAtMs: r.deletedAtMs ?? null,
        receivedAtMs: serverNowMs,
        payloadVersion: r.payloadVersion,
        payload: r.payload,
      }));
      await db
        .insert(sleepSessions)
        .values(values)
        .onConflictDoUpdate({
          target: sleepSessions.id,
          set: {
            isoDate: sql`excluded.iso_date`,
            updatedAtMs: sql`excluded.updated_at_ms`,
            deletedAtMs: sql`excluded.deleted_at_ms`,
            receivedAtMs: sql`excluded.received_at_ms`,
            payloadVersion: sql`excluded.payload_version`,
            payload: sql`excluded.payload`,
          },
          // LWW guard — older writes are ignored.
          where: sql`excluded.updated_at_ms > ${sleepSessions.updatedAtMs}`,
        });
      return rows.length;
    },

    async fetchSince({ sinceMs, limit }: SleepSessionsListOptions): Promise<SleepSessionRow[]> {
      const rows = await db
        .select()
        .from(sleepSessions)
        .where(gt(sleepSessions.receivedAtMs, sinceMs))
        .orderBy(asc(sleepSessions.receivedAtMs), asc(sleepSessions.id))
        .limit(limit);
      return rows.map(rowToWire);
    },

    async fetchRange({
      fromIso,
      toIso,
      limit = 10_000,
    }: SleepSessionsRangeOptions): Promise<SleepSessionRow[]> {
      const rows = await db
        .select()
        .from(sleepSessions)
        .where(
          and(between(sleepSessions.isoDate, fromIso, toIso), isNull(sleepSessions.deletedAtMs)),
        )
        .orderBy(asc(sleepSessions.isoDate), asc(sleepSessions.id))
        .limit(limit);
      return rows.map(rowToWire);
    },
  };
}
