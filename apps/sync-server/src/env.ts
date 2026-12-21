import 'dotenv/config';

import { scopeOfGroup, type Scope } from '@zykeco/data-api';
import { OPTIONAL_SHARING_GROUPS } from '@zykeco/sync-protocol';

export interface Env {
  port: number;
  databaseUrl: string;
  readSecret: string;
  writeSecret: string;
  /**
   * Public-facing base URL (no trailing slash), e.g. `https://sync.example.com`.
   * Used to build OAuth discovery + redirect URLs. When unset, the issuer is
   * derived from the incoming request (with `X-Forwarded-Proto` / `Host`
   * honored) — which is fine for tests + local dev but unreliable behind some
   * proxy setups. Production deployments should set this explicitly.
   */
  publicUrl: string | null;
  mcp: McpEnv | null;
  /** The REST data API (`/v1/data`, `/v1/whoami`, `/v1/openapi.json`); null when disabled. */
  restApi: RestApiEnv | null;
}

export interface RestApiEnv {
  /** Extra read-only keys from `API_KEYS`: `data:read`, or limited to some groups. */
  apiKeys: ApiKey[];
}

/** One `API_KEYS` entry. The name is public (it is the key id in `/v1/whoami`). */
export interface ApiKey {
  name: string;
  secret: string;
  /**
   * What the key may read: `['data:read']` (every group, also groups added
   * later) without a third part, otherwise one `data:read:<group>` per listed
   * group (`basics` is implied).
   */
  scopes: Scope[];
}

/** The shortest secret `API_KEYS` accepts. */
export const API_KEY_MIN_LENGTH = 32;

export interface McpEnv {
  clientId: string;
  tokenSecret: string;
  tokenTtlSeconds: number;
  /** Whether to issue refresh tokens on the authorization_code grant. */
  refreshEnabled: boolean;
  /** Lifetime of a freshly issued (or re-issued) refresh token, in seconds. */
  refreshTtlSeconds: number;
  /**
   * Absolute cap on a refresh-token chain, in seconds from first issue. Once a
   * refresh token's chain is older than this, re-issue stops extending it and
   * the user must re-authenticate. Prevents an indefinitely sliding session.
   */
  refreshMaxTtlSeconds: number;
}

export function loadEnv(): Env {
  const port = Number(process.env.PORT ?? 3000);
  const databaseUrl = process.env.DATABASE_URL ?? 'file:./data/sync.db';
  const readSecret = required('READ_SECRET');
  const writeSecret = required('WRITE_SECRET');

  const publicUrl = process.env.PUBLIC_URL ? normalizePublicUrl(process.env.PUBLIC_URL) : null;

  const mcpEnabled = (process.env.MCP_ENABLED ?? 'true').toLowerCase() !== 'false';
  let mcp: McpEnv | null = null;
  if (mcpEnabled) {
    const refreshTtlSeconds = positiveIntEnv('MCP_REFRESH_TTL_SECONDS', 2592000); // 30d
    const refreshMaxTtlSeconds = positiveIntEnv('MCP_REFRESH_MAX_TTL_SECONDS', 7776000); // 90d
    if (refreshMaxTtlSeconds < refreshTtlSeconds) {
      throw new Error(
        `MCP_REFRESH_MAX_TTL_SECONDS (${refreshMaxTtlSeconds}) must be >= MCP_REFRESH_TTL_SECONDS (${refreshTtlSeconds})`,
      );
    }
    mcp = {
      clientId: required('MCP_CLIENT_ID'),
      tokenSecret: requiredSecret('MCP_TOKEN_SECRET', 32),
      tokenTtlSeconds: positiveIntEnv('MCP_TOKEN_TTL_SECONDS', 3600),
      refreshEnabled: (process.env.MCP_REFRESH_ENABLED ?? 'true').toLowerCase() !== 'false',
      refreshTtlSeconds,
      refreshMaxTtlSeconds,
    };
  }

  let restApi: RestApiEnv | null = null;
  if (booleanEnv('REST_API_ENABLED', true)) {
    const apiKeys = parseApiKeys(process.env.API_KEYS ?? '');
    // A key is read-only and revocable on its own: it must never also be the
    // sync write secret, the read secret or the MCP signing secret (removing
    // the entry would not revoke what those grant). The signing secret is
    // checked whenever it is set, also while MCP is off.
    const tokenSecret = process.env.MCP_TOKEN_SECRET ?? '';
    const reused = apiKeys.find(
      (k) =>
        k.secret === readSecret ||
        k.secret === writeSecret ||
        (tokenSecret !== '' && k.secret === tokenSecret),
    );
    if (reused) {
      throw new Error(
        `API_KEYS entry ${reused.name}: the secret must differ from READ_SECRET, WRITE_SECRET and MCP_TOKEN_SECRET`,
      );
    }
    restApi = { apiKeys };
  }

  return { port, databaseUrl, readSecret, writeSecret, publicUrl, mcp, restApi };
}

const API_KEY_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * An API key secret is one bearer token: the RFC 6750 `b64token` characters
 * (letters, digits, `-._~+/`, then optional trailing `=`), no whitespace, so
 * `Authorization: Bearer <secret>` carries exactly one component.
 */
const API_KEY_SECRET = /^[A-Za-z0-9\-._~+/]+=*$/;

/**
 * Parses a `true` / `false` switch (trimmed, any case). Unset or empty keeps
 * `def`; anything else fails startup, so a typo never silently turns a
 * switch on.
 */
function booleanEnv(name: string, def: boolean): boolean {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (raw === '') return def;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${name} must be true or false`);
}

type OptionalGroup = (typeof OPTIONAL_SHARING_GROUPS)[number];

const OPTIONAL_GROUPS: ReadonlySet<string> = new Set(OPTIONAL_SHARING_GROUPS);

/**
 * Parses `API_KEYS`: entries separated by commas, each `name:secret` (reads
 * every group, `data:read`) or `name:secret:groups` with the groups separated
 * by `|` (e.g. `coach:<secret>:sleep|activity`, reads those groups and
 * `basics`). A secret never contains `:` or `|`, so the format is unambiguous.
 * Names must be unique and match `[A-Za-z0-9_.-]{1,64}`; secrets must be
 * unique, one bearer token (`API_KEY_SECRET`) and at least
 * {@link API_KEY_MIN_LENGTH} characters; groups must be known optional groups
 * (`basics` is always included and is not listed). Errors name the entry by
 * position or name, never by its secret, so a typo never prints a key into a
 * log.
 */
export function parseApiKeys(raw: string): ApiKey[] {
  const keys: ApiKey[] = [];
  const entries = raw
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
  entries.forEach((entry, index) => {
    const parts = entry.split(':');
    if (parts.length < 2 || parts.length > 3) {
      throw new Error(
        `API_KEYS entry ${index + 1} is not in the form name:secret or name:secret:groups`,
      );
    }
    const name = parts[0]!.trim();
    const secret = parts[1]!.trim();
    if (!API_KEY_NAME.test(name)) {
      throw new Error(
        `API_KEYS entry ${index + 1}: the name must be 1 to 64 characters of A-Z, a-z, 0-9, _ . -`,
      );
    }
    if (!API_KEY_SECRET.test(secret)) {
      throw new Error(
        `API_KEYS entry ${name}: the secret must be one token of A-Z, a-z, 0-9, - . _ ~ + / (optionally ending in =), without spaces`,
      );
    }
    if (secret.length < API_KEY_MIN_LENGTH) {
      throw new Error(
        `API_KEYS entry ${name}: the secret must be at least ${API_KEY_MIN_LENGTH} characters (got ${secret.length})`,
      );
    }
    if (keys.some((k) => k.name === name)) {
      throw new Error(`API_KEYS entry ${name}: the name is used twice`);
    }
    if (keys.some((k) => k.secret === secret)) {
      throw new Error(`API_KEYS entry ${name}: the secret is used by another entry`);
    }
    const scopes = parts.length === 3 ? groupScopes(name, parts[2]!) : (['data:read'] as Scope[]);
    keys.push({ name, secret, scopes });
  });
  return keys;
}

/** The scopes of an entry's third part: `|`-separated optional groups, at least one. */
function groupScopes(name: string, raw: string): Scope[] {
  const groups = raw.split('|').map((g) => g.trim());
  if (groups.length === 0 || groups.some((g) => g === '')) {
    throw new Error(
      `API_KEYS entry ${name}: list the groups after the second colon, separated by | (e.g. sleep|activity)`,
    );
  }
  for (const group of groups) {
    if (!OPTIONAL_GROUPS.has(group)) {
      // Named only when it looks like a group name: a misplaced secret is never printed.
      const shown = /^[a-z_]{1,32}$/.test(group) ? ` ${group}` : '';
      throw new Error(
        `API_KEYS entry ${name}: unknown group${shown}; use ${OPTIONAL_SHARING_GROUPS.join(', ')} (basics is always included)`,
      );
    }
  }
  const listed = new Set(groups);
  return OPTIONAL_SHARING_GROUPS.filter((g: OptionalGroup) => listed.has(g)).map(scopeOfGroup);
}

/**
 * Parse an env var as a positive (>= 1) integer number of seconds, falling back
 * to `def` when unset. Throws on non-numeric, non-finite, non-integer, zero, or
 * negative values so a typo'd TTL fails loudly at startup rather than silently
 * minting unusable tokens.
 */
function positiveIntEnv(name: string, def: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${name} must be a positive integer (got: ${raw})`);
  }
  return n;
}

/**
 * Like `required`, but additionally enforces a minimum length. Used for the
 * HMAC signing secret: it now protects refresh tokens that live for weeks, so a
 * short/guessable value would let an attacker forge long-lived bearer tokens.
 * The `>= 32 chars` floor admits a raw 32-byte secret (and any longer hex/base64
 * encoding of one) while rejecting placeholder values like `change-me-...`.
 */
function requiredSecret(name: string, minLen: number): string {
  const value = required(name);
  if (value.length < minLen) {
    throw new Error(`${name} must be at least ${minLen} characters (got ${value.length})`);
  }
  return value;
}

function normalizePublicUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`PUBLIC_URL is not a valid URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`PUBLIC_URL must use http or https: ${raw}`);
  }
  // Drop any trailing slash so callers can do `${publicUrl}/mcp/...`.
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, '')}`;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}
