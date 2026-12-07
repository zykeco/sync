import { jx, numberOf, type SqlRow, type SqlStatement } from '../sql.js';
import { formatTzIso } from './transforms.js';

export interface TimezoneRow {
  timezone: string;
  utcOffsetMinutes: number;
  effectiveFrom: number;
}

export interface TimezoneResolver {
  /** The timezone active at the given UTC ms, or null for an empty history. */
  resolveAt(utcMs: number): TimezoneRow | null;
  /** The instant as ISO 8601 with the offset active then, or null. */
  isoAt(utcMs: number | null): string | null;
}

/** The user's timezone history, newest first. */
export const TIMEZONES_STATEMENT: SqlStatement = {
  sql:
    `SELECT ${jx('timezone')} AS timezone, ${jx('utcOffsetMinutes')} AS offset, ` +
    `${jx('effectiveFrom')} AS effective_from FROM records ` +
    "WHERE collection = 'user_timezones' ORDER BY effective_from DESC",
  args: [],
};

/**
 * The resolver over the rows of {@link TIMEZONES_STATEMENT}. Same rule as the
 * app's own readers: an instant before the first row takes the oldest row's
 * zone; only an empty history has no answer. A row without a numeric
 * `effectiveFrom` has no place in the history and is left out.
 */
export function createTimezoneResolver(rows: readonly SqlRow[]): TimezoneResolver {
  const history: TimezoneRow[] = rows
    .filter((r) => typeof r.effective_from === 'number' && Number.isFinite(r.effective_from))
    .map((r) => ({
      timezone: typeof r.timezone === 'string' ? r.timezone : '',
      utcOffsetMinutes: numberOf(r.offset),
      effectiveFrom: r.effective_from as number,
    }));

  function resolveAt(utcMs: number): TimezoneRow | null {
    if (!Number.isFinite(utcMs)) return null;
    for (const row of history) {
      if (row.effectiveFrom <= utcMs) return row;
    }
    return history.at(-1) ?? null;
  }

  return {
    resolveAt,
    isoAt(utcMs) {
      if (utcMs === null || !Number.isFinite(utcMs)) return null;
      const row = resolveAt(utcMs);
      return row ? formatTzIso(utcMs, row.utcOffsetMinutes) : null;
    },
  };
}
