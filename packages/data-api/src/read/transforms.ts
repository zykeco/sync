/**
 * A UTC instant as ISO 8601 with the given offset, to the second:
 * `formatTzIso(1716115262000, 120) === '2024-05-19T12:41:02+02:00'`.
 */
export function formatTzIso(utcMs: number, offsetMinutes: number): string {
  if (!Number.isFinite(utcMs) || !Number.isFinite(offsetMinutes)) {
    throw new Error(`formatTzIso: non-finite input (${utcMs}, ${offsetMinutes})`);
  }
  const shifted = new Date(utcMs + offsetMinutes * 60_000);
  const pad = (n: number, w = 2) => n.toString().padStart(w, '0');
  const date = `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
  const time = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date}T${time}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** A signed duration in seconds as `hh:mm:ss` (hours are not wrapped at 24). */
export function formatHmsFromSeconds(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds)) {
    throw new Error(`formatHmsFromSeconds: non-finite input (${totalSeconds})`);
  }
  const sign = totalSeconds < 0 ? '-' : '';
  const abs = Math.floor(Math.abs(totalSeconds));
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${sign}${pad(Math.floor(abs / 3600))}:${pad(Math.floor((abs % 3600) / 60))}:${pad(abs % 60)}`;
}
