import type {
  SleepSessionsListOptions,
  SleepSessionsRangeOptions,
  SleepSessionsStore,
} from '@zykeco/server-core';
import type { SleepSessionRow, SleepSessionWrite } from '@zykeco/sync-protocol';
import { asc, between, gt, inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { sleepSessions } from '../db/schema.js';

type Row = typeof sleepSessions.$inferSelect;

function rowToWire(r: Row): SleepSessionRow {
  return {
    id: r.id,
    isoDate: r.isoDate,
    updatedAt: r.updatedAt,
    payloadVersion: r.payloadVersion,
    payload: (r.payload as Record<string, unknown>) ?? {},
  };
}

export function createSleepSessionsStore(db: Db): SleepSessionsStore {
  return {
    async upsertBatch(rows: readonly SleepSessionWrite[], _serverNowMs: number): Promise<number[]> {
      if (rows.length === 0) return [];
      const values = rows.map((r) => ({
        id: r.id,
        isoDate: r.isoDate,
        updatedAt: r.updatedAt,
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
            updatedAt: sql`excluded.updated_at`,
            payloadVersion: sql`excluded.payload_version`,
            payload: sql`excluded.payload`,
          },
          // LWW guard — older writes are ignored.
          where: sql`excluded.updated_at > ${sleepSessions.updatedAt}`,
        });
      return rows.map((r) => r.id);
    },

    async deleteBatch(ids: readonly number[]): Promise<number[]> {
      if (ids.length === 0) return [];
      await db.delete(sleepSessions).where(inArray(sleepSessions.id, [...ids]));
      return [...ids];
    },

    async fetchSince({ sinceMs, limit }: SleepSessionsListOptions): Promise<SleepSessionRow[]> {
      const rows = await db
        .select()
        .from(sleepSessions)
        .where(gt(sleepSessions.updatedAt, sinceMs))
        .orderBy(asc(sleepSessions.updatedAt), asc(sleepSessions.id))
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
        .where(between(sleepSessions.isoDate, fromIso, toIso))
        .orderBy(asc(sleepSessions.isoDate), asc(sleepSessions.id))
        .limit(limit);
      return rows.map(rowToWire);
    },
  };
}
