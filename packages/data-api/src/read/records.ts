import { idOf, numberOf, parseJsonColumn, type SqlRow } from '../sql.js';

/** A `records` row with its JSON columns parsed. */
export interface RecordRow {
  collection: string;
  id: number | string;
  updatedAt: number;
  payloadVersion: number;
  payload: Record<string, unknown>;
  attachment?: unknown;
}

/** Columns every record read selects; `attachment` only where asked for. */
export const RECORD_COLUMNS = 'collection, id, updated_at, payload_version, payload';

export function recordOf(row: SqlRow): RecordRow {
  const payload = parseJsonColumn(row.payload);
  const record: RecordRow = {
    collection: String(row.collection),
    id: idOf(row.id),
    updatedAt: numberOf(row.updated_at),
    payloadVersion: numberOf(row.payload_version),
    payload:
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {},
  };
  if (Object.hasOwn(row, 'attachment')) record.attachment = parseJsonColumn(row.attachment);
  return record;
}

/** Payload fields lifted next to the record's `id` and `updatedAt` (the envelope wins). */
export function flatten(r: RecordRow): Record<string, unknown> {
  return { ...r.payload, id: r.id, updatedAt: r.updatedAt };
}

/** The raw record shape of `/v1/data/records` and the change feed. */
export function rawRecord(r: RecordRow, withAttachment = false): Record<string, unknown> {
  const out: Record<string, unknown> = {
    collection: r.collection,
    id: r.id,
    updatedAt: r.updatedAt,
    payloadVersion: r.payloadVersion,
    payload: r.payload,
  };
  if (withAttachment) out.attachment = r.attachment ?? null;
  return out;
}

/**
 * A path segment as a record id: ids are integers or strings, and a segment is
 * always text, so an all-digit segment matches the integer id and the text id
 * of the same digits (the integer wins when both exist).
 */
export function idCandidates(segment: string): (number | string)[] {
  if (/^(0|[1-9]\d{0,15})$/.test(segment)) {
    const n = Number(segment);
    if (Number.isSafeInteger(n)) return [n, segment];
  }
  return [segment];
}
