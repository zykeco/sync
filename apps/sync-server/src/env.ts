import 'dotenv/config';

export interface Env {
  port: number;
  databaseUrl: string;
  readSecret: string;
  writeSecret: string;
  mcp: McpEnv | null;
}

export interface McpEnv {
  clientId: string;
  tokenSecret: string;
  tokenTtlSeconds: number;
}

export function loadEnv(): Env {
  const port = Number(process.env.PORT ?? 3000);
  const databaseUrl = process.env.DATABASE_URL ?? 'file:./data/sync.db';
  const readSecret = required('READ_SECRET');
  const writeSecret = required('WRITE_SECRET');

  const mcpEnabled = (process.env.MCP_ENABLED ?? 'true').toLowerCase() !== 'false';
  const mcp = mcpEnabled
    ? {
        clientId: required('MCP_CLIENT_ID'),
        tokenSecret: required('MCP_TOKEN_SECRET'),
        tokenTtlSeconds: Number(process.env.MCP_TOKEN_TTL_SECONDS ?? 3600),
      }
    : null;

  return { port, databaseUrl, readSecret, writeSecret, mcp };
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}
