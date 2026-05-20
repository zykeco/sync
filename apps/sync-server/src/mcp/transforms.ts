/**
 * Format a UTC instant as an ISO 8601 string with a timezone offset attached.
 *
 *   formatTzIso(1716115262000, 120) === '2024-05-19T12:01:02+02:00'
 *
 * Seconds precision only — sub-second is intentionally dropped because none of
 * the source timestamps carry it meaningfully.
 */
export function formatTzIso(utcMs: number, offsetMinutes: number): string {
  if (!Number.isFinite(utcMs) || !Number.isFinite(offsetMinutes)) {
    throw new Error(`formatTzIso: non-finite input (${utcMs}, ${offsetMinutes})`);
  }
  const shifted = new Date(utcMs + offsetMinutes * 60_000);
  const yyyy = shifted.getUTCFullYear().toString().padStart(4, '0');
  const mm = (shifted.getUTCMonth() + 1).toString().padStart(2, '0');
  const dd = shifted.getUTCDate().toString().padStart(2, '0');
  const HH = shifted.getUTCHours().toString().padStart(2, '0');
  const MM = shifted.getUTCMinutes().toString().padStart(2, '0');
  const SS = shifted.getUTCSeconds().toString().padStart(2, '0');
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const offH = Math.floor(abs / 60)
    .toString()
    .padStart(2, '0');
  const offM = (abs % 60).toString().padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${HH}:${MM}:${SS}${sign}${offH}:${offM}`;
}

/**
 * Format a signed duration in seconds as `hh:mm:ss` (or `-hh:mm:ss`). Supports
 * durations larger than 24h — hours are not modulo'd.
 */
export function formatHmsFromSeconds(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds)) {
    throw new Error(`formatHmsFromSeconds: non-finite input (${totalSeconds})`);
  }
  const sign = totalSeconds < 0 ? '-' : '';
  const abs = Math.floor(Math.abs(totalSeconds));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  return `${sign}${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s
    .toString()
    .padStart(2, '0')}`;
}
