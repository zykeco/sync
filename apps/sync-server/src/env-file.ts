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

/** A line that starts an assignment, as dotenv reads it (`KEY=`, `export KEY=`, `KEY: `). */
const ASSIGNMENT = /^\s*(?:export\s+)?([\w.-]+)(?:\s*=|:\s)\s*(.*)$/;

/** Whether `text` holds the quote `q` unescaped (a closing quote of a multiline value). */
function closes(text: string, q: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === q) return true;
  }
  return false;
}

/**
 * The single-line assignments of each key, by line index, skipping the lines
 * inside a multiline quoted value (dotenv reads `KEY="a` up to the line with
 * the closing quote as one value). An assignment that opens such a value is
 * not single-line, so it is never rewritten in place.
 */
function singleLineAssignments(lines: readonly string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let i = 0; i < lines.length; i++) {
    const m = ASSIGNMENT.exec(lines[i]!);
    if (!m) continue;
    const [, key, value] = m as unknown as [string, string, string];
    const q = value[0];
    if ((q === '"' || q === "'" || q === '`') && !closes(value.slice(1), q)) {
      // A multiline value when a later line closes the quote; otherwise
      // dotenv reads the line as an unquoted single-line value.
      const end = lines.findIndex((l, j) => j > i && closes(l, q));
      if (end > i) {
        i = end;
        continue;
      }
    }
    out.set(key, [...(out.get(key) ?? []), i]);
  }
  return out;
}

/**
 * Fills in what `zyke-sync-startup` owns without touching anything else: a
 * missing `PORT` or `DATABASE_URL` gets its default, a missing or empty
 * `READ_SECRET` or `WRITE_SECRET` a generated secret. Every other line
 * (`API_KEYS`, `MCP_*`, comments, blank lines, multiline values) stays as it
 * was, in order. An empty secret is filled in on its own line when that line
 * is the key's effective, single-line assignment; otherwise, and for a
 * missing key, a new assignment is appended (dotenv lets the last one win).
 * The result is checked by parsing it again: every other value must read
 * exactly as before (a layout the scan misreads, such as a quote opening on
 * the line after `KEY=`, falls back to appending), and a file it cannot fix
 * safely fails instead of being written.
 */
export function updateEnvFile(
  existing: string | null,
  generateSecret: () => string,
): EnvFileUpdate {
  const original = existing ?? '';
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original === '' ? [] : original.replace(/\r?\n$/, '').split(/\r?\n/);
  const current = parse(original);
  const wanted = new Map<string, string>();

  for (const [key, value] of Object.entries(STARTUP_DEFAULTS)) {
    if (current[key] === undefined) wanted.set(key, value);
  }
  for (const key of STARTUP_SECRETS) {
    if (!current[key]) wanted.set(key, generateSecret());
  }
  const filled = [...wanted.keys()];
  if (existing !== null && filled.length === 0) {
    return { text: original, changed: false, filled, values: current };
  }

  // The edit is accepted only if dotenv reads exactly the old values plus the
  // filled-in ones: every generated value set, every other value unchanged,
  // and no key appearing or disappearing.
  const expected: Record<string, string> = { ...current, ...Object.fromEntries(wanted) };
  const holds = (text: string) => {
    const values = parse(text);
    const keys = Object.keys(values);
    return (
      keys.length === Object.keys(expected).length &&
      keys.every((key) => Object.hasOwn(expected, key) && values[key] === expected[key])
    );
  };

  // In place where the key's last assignment is one plain line, else appended.
  const assignments = singleLineAssignments(lines);
  const inPlace = [...lines];
  const appended: string[] = [];
  for (const [key, value] of wanted) {
    const at = assignments.get(key)?.at(-1);
    if (at !== undefined) inPlace[at] = `${key}=${value}`;
    else appended.push(`${key}=${value}`);
  }
  let text = [...inPlace, ...appended].join(eol) + eol;
  if (!holds(text)) {
    // The file did not read as scanned (an in-place edit changed another value
    // or the key set): keep every existing line and append instead.
    text = [...lines, ...[...wanted].map(([k, v]) => `${k}=${v}`)].join(eol) + eol;
  }
  if (!holds(text)) {
    throw new Error(
      `.env could not be updated safely (check for an unclosed quote); set ${filled.join(', ')} by hand`,
    );
  }
  return { text, changed: true, filled, values: parse(text) };
}
