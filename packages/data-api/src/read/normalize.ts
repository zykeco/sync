/**
 * Typed resources present the app's payloads in one consistent shape: payload
 * fields lifted next to the record's `id` and `updatedAt`, JSON stored as text
 * parsed, 0/1 flags as booleans. Fields the API does not know pass through
 * unchanged, so a field a newer app adds reaches clients without a release.
 */

/** A JSON value the app stores as text, parsed; anything else unchanged. */
export function jsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * An Assessment metric's `anchors`: the object as sent, also when the app sent
 * it as JSON text; null for anything else (malformed text, a scalar, an array),
 * so a row always carries the object-or-null the schema documents.
 */
export function assessmentAnchors(value: unknown): Record<string, unknown> | null {
  const parsed = typeof value === 'string' ? jsonText(value) : value;
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

/** A 0/1 (or boolean) flag as a boolean; null when absent or not a flag. */
export function flag(value: unknown): boolean | null {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return null;
}

export function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Apply `fn` to the listed keys that are present. */
export function mapKeys(
  row: Record<string, unknown>,
  keys: readonly string[],
  fn: (value: unknown) => unknown,
): void {
  for (const key of keys) {
    if (Object.hasOwn(row, key)) row[key] = fn(row[key]);
  }
}
