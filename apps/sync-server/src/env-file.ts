import { parse } from 'dotenv';

/** The keys `zyke-sync-startup` fills in; every other line of `.env` is kept as it is. */
export const STARTUP_DEFAULTS = {
  PORT: '3000',
  DATABASE_URL: 'file:./data/sync.db',
} as const;

export const STARTUP_SECRETS = ['READ_SECRET', 'WRITE_SECRET'] as const;

export interface EnvFileUpdate {
  /** The new file content. */
  text: string;
  /** Whether `text` differs from the existing file (or there was none). */
  changed: boolean;
  /** The keys that were added or filled in, for the log (never their values). */
  filled: string[];
  /** The effective values, as dotenv reads the new file. */
  values: Record<string, string>;
}

const lineOf = (key: string) => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);

/**
 * Fills in what `zyke-sync-startup` owns without touching anything else: a
 * missing `PORT` or `DATABASE_URL` gets its default, a missing or empty
 * `READ_SECRET` or `WRITE_SECRET` a generated secret. Every other line
 * (`API_KEYS`, `MCP_*`, comments, blank lines) stays as it was, in order. An
 * empty secret is filled in on its own line; a missing key is appended.
 */
export function updateEnvFile(
  existing: string | null,
  generateSecret: () => string,
): EnvFileUpdate {
  const original = existing ?? '';
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original === '' ? [] : original.replace(/\r?\n$/, '').split(/\r?\n/);
  const current = parse(original);
  const filled: string[] = [];

  const set = (key: string, value: string) => {
    filled.push(key);
    const pattern = lineOf(key);
    // dotenv lets the last assignment win, so the last one is the one to fill in.
    for (let i = lines.length - 1; i >= 0; i--) {
      if (pattern.test(lines[i]!)) {
        lines[i] = `${key}=${value}`;
        return;
      }
    }
    lines.push(`${key}=${value}`);
  };

  for (const [key, value] of Object.entries(STARTUP_DEFAULTS)) {
    if (current[key] === undefined) set(key, value);
  }
  for (const key of STARTUP_SECRETS) {
    if (!current[key]) set(key, generateSecret());
  }

  const text = filled.length === 0 && existing !== null ? original : lines.join(eol) + eol;
  return { text, changed: existing === null || filled.length > 0, filled, values: parse(text) };
}
