import { badRequest } from '../errors.js';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DIGITS = /^-?\d{1,16}$/;
// An ISO 8601 date-time with seconds optional, fractions optional and a zone required.
const ISO_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * Whether `YYYY-MM-DD` names a real calendar day. `Date.parse` alone is no
 * check: engines roll `2026-02-30` over to March 2 instead of refusing it.
 */
function isCalendarDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  // Day 0 of the next month is the last day of this one; setUTCFullYear, as
  // Date.UTC maps the years 0..99 onto 1900..1999.
  const last = new Date(0);
  last.setUTCFullYear(year, month, 0);
  return day <= last.getUTCDate();
}

export function parseIsoDate(name: string, value: string): string {
  if (!isCalendarDate(value)) {
    throw badRequest(`${name} must be an ISO date (YYYY-MM-DD)`, { parameter: name });
  }
  return value;
}

/** A date-time whose every field is in range: hours 0..23, offsets up to ±23:59. */
function parseIsoDateTime(value: string): number | null {
  const m = ISO_DATE_TIME.exec(value);
  if (!m || !isCalendarDate(m[1]!)) return null;
  const [hour, minute, second] = [Number(m[2]), Number(m[3]), Number(m[4] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (m[5] !== 'Z' && (Number(m[7]) > 23 || Number(m[8]) > 59)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** An instant given as UTC milliseconds or as an ISO 8601 date-time with a zone. */
export function parseInstant(name: string, value: string): number {
  if (DIGITS.test(value)) {
    const n = Number(value);
    if (Number.isSafeInteger(n)) return n;
  }
  const ms = parseIsoDateTime(value);
  if (ms !== null) return ms;
  throw badRequest(
    `${name} must be UTC milliseconds or an ISO 8601 date-time with a zone (2026-12-01T08:00:00Z)`,
    { parameter: name },
  );
}
