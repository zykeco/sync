import type {
  SleepSessionsListOptions,
  SleepSessionsRangeOptions,
  SleepSessionsStore,
} from '@zykeco/server-core';
import type { SleepCycle, SleepSessionRow, SleepSessionWrite } from '@zykeco/sync-protocol';
import { and, asc, between, eq, gt, sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { sleepSessions } from '../db/schema.js';

type Row = typeof sleepSessions.$inferSelect;

function rowToWire(r: Row): SleepSessionRow {
  return {
    type: r.type,
    isoDate: r.isoDate,
    sleepOnsetS: r.sleepOnsetS,
    wakeTimeS: r.wakeTimeS,
    totalInBedS: r.totalInBedS,
    totalSleepS: r.totalSleepS,
    wasoS: r.wasoS,
    sleepEfficiency: r.sleepEfficiency,
    restorativeSleepS: r.restorativeSleepS,
    cycles: (r.cyclesJson as SleepCycle[]) ?? [],
    binaryModelVersion: r.binaryModelVersion,
    stagesModelVersion: r.stagesModelVersion,
    isManual: r.isManual === 1 ? 1 : 0,
    sleepDeficitS: r.sleepDeficitS,
    sleepConsistencyPct: r.sleepConsistencyPct,
    sleepStressBurden: r.sleepStressBurden,
    sleepScore: r.sleepScore,
    sleepScoreConfidence: r.sleepScoreConfidence,
    sleepScoreActiveComponents: (r.sleepScoreActiveComponentsJson as string[] | null) ?? null,
    sleepScoreValidNights: r.sleepScoreValidNights,
    createdAtMs: r.createdAtMs,
    updatedAtMs: r.updatedAtMs,
    receivedAtMs: r.receivedAtMs,
  };
}

export function createSleepSessionsStore(db: Db): SleepSessionsStore {
  return {
    async upsertBatch(rows: readonly SleepSessionWrite[], serverNowMs: number): Promise<number> {
      if (rows.length === 0) return 0;
      const values = rows.map((r) => ({
        type: r.type,
        isoDate: r.isoDate,
        sleepOnsetS: r.sleepOnsetS,
        wakeTimeS: r.wakeTimeS,
        totalInBedS: r.totalInBedS,
        totalSleepS: r.totalSleepS,
        wasoS: r.wasoS,
        sleepEfficiency: r.sleepEfficiency,
        restorativeSleepS: r.restorativeSleepS,
        cyclesJson: r.cycles,
        binaryModelVersion: r.binaryModelVersion,
        stagesModelVersion: r.stagesModelVersion,
        isManual: r.isManual,
        sleepDeficitS: r.sleepDeficitS,
        sleepConsistencyPct: r.sleepConsistencyPct,
        sleepStressBurden: r.sleepStressBurden,
        sleepScore: r.sleepScore,
        sleepScoreConfidence: r.sleepScoreConfidence,
        sleepScoreActiveComponentsJson: r.sleepScoreActiveComponents,
        sleepScoreValidNights: r.sleepScoreValidNights,
        createdAtMs: r.createdAtMs,
        updatedAtMs: r.updatedAtMs,
        receivedAtMs: serverNowMs,
      }));
      await db
        .insert(sleepSessions)
        .values(values)
        .onConflictDoUpdate({
          target: [sleepSessions.type, sleepSessions.isoDate],
          set: {
            sleepOnsetS: sql`excluded.sleep_onset_s`,
            wakeTimeS: sql`excluded.wake_time_s`,
            totalInBedS: sql`excluded.total_in_bed_s`,
            totalSleepS: sql`excluded.total_sleep_s`,
            wasoS: sql`excluded.waso_s`,
            sleepEfficiency: sql`excluded.sleep_efficiency`,
            restorativeSleepS: sql`excluded.restorative_sleep_s`,
            cyclesJson: sql`excluded.cycles_json`,
            binaryModelVersion: sql`excluded.binary_model_version`,
            stagesModelVersion: sql`excluded.stages_model_version`,
            isManual: sql`excluded.is_manual`,
            sleepDeficitS: sql`excluded.sleep_deficit_s`,
            sleepConsistencyPct: sql`excluded.sleep_consistency_pct`,
            sleepStressBurden: sql`excluded.sleep_stress_burden`,
            sleepScore: sql`excluded.sleep_score`,
            sleepScoreConfidence: sql`excluded.sleep_score_confidence`,
            sleepScoreActiveComponentsJson: sql`excluded.sleep_score_active_components_json`,
            sleepScoreValidNights: sql`excluded.sleep_score_valid_nights`,
            createdAtMs: sql`excluded.created_at_ms`,
            updatedAtMs: sql`excluded.updated_at_ms`,
            receivedAtMs: sql`excluded.received_at_ms`,
          },
        });
      return rows.length;
    },

    async fetchSince({ sinceMs, limit }: SleepSessionsListOptions): Promise<SleepSessionRow[]> {
      const rows = await db
        .select()
        .from(sleepSessions)
        .where(gt(sleepSessions.receivedAtMs, sinceMs))
        .orderBy(
          asc(sleepSessions.receivedAtMs),
          asc(sleepSessions.type),
          asc(sleepSessions.isoDate),
        )
        .limit(limit);
      return rows.map(rowToWire);
    },

    async fetchRange({
      fromIso,
      toIso,
      type,
      limit = 10_000,
    }: SleepSessionsRangeOptions): Promise<SleepSessionRow[]> {
      const dateClause = between(sleepSessions.isoDate, fromIso, toIso);
      const where = type ? and(dateClause, eq(sleepSessions.type, type)) : dateClause;
      const rows = await db
        .select()
        .from(sleepSessions)
        .where(where)
        .orderBy(asc(sleepSessions.isoDate), asc(sleepSessions.type))
        .limit(limit);
      return rows.map(rowToWire);
    },
  };
}
