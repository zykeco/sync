import 'dotenv/config';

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
}

export interface McpEnv {
  clientId: string;
  tokenSecret: string;
  tokenTtlSeconds: number;
  /** Whether to issue refresh tokens on the authorization_code grant. */
  refreshEnabled: boolean;
  /** Lifetime of a freshly issued (or rotated) refresh token, in seconds. */
  refreshTtlSeconds: number;
  /**
   * Absolute cap on a refresh-token chain, in seconds from first issue. Once a
   * refresh token's chain is older than this, rotation stops extending it and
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
  const mcp = mcpEnabled
    ? {
        clientId: required('MCP_CLIENT_ID'),
        tokenSecret: required('MCP_TOKEN_SECRET'),
        tokenTtlSeconds: Number(process.env.MCP_TOKEN_TTL_SECONDS ?? 3600),
        refreshEnabled: (process.env.MCP_REFRESH_ENABLED ?? 'true').toLowerCase() !== 'false',
        refreshTtlSeconds: Number(process.env.MCP_REFRESH_TTL_SECONDS ?? 2592000), // 30d
        refreshMaxTtlSeconds: Number(process.env.MCP_REFRESH_MAX_TTL_SECONDS ?? 7776000), // 90d
      }
    : null;

  return { port, databaseUrl, readSecret, writeSecret, publicUrl, mcp };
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
