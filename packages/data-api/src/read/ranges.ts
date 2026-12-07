import { badRequest } from '../errors.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DIGITS = /^-?\d{1,16}$/;
// An ISO 8601 date-time with seconds optional, fractions optional and a zone required.
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

export function parseIsoDate(name: string, value: string): string {
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw badRequest(`${name} must be an ISO date (YYYY-MM-DD)`, { parameter: name });
  }
  return value;
}

/** An instant given as UTC milliseconds or as an ISO 8601 date-time with a zone. */
export function parseInstant(name: string, value: string): number {
  if (DIGITS.test(value)) {
    const n = Number(value);
    if (Number.isSafeInteger(n)) return n;
  }
  if (ISO_DATE_TIME.test(value)) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return ms;
  }
  throw badRequest(
    `${name} must be UTC milliseconds or an ISO 8601 date-time with a zone (2026-12-01T08:00:00Z)`,
    { parameter: name },
  );
}
