import { serve, type ServerType } from '@hono/node-server';
import type { Hono } from 'hono';

import { buildApp } from '../src/app.js';
import { createDb, type Db } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import type { ApiKey, Env } from '../src/env.js';

export interface TestContext {
  url: string;
  db: Db;
  env: Env;
  close(): Promise<void>;
}

export interface TestEnvOverrides {
  mcpEnabled?: boolean;
  mcpClientId?: string;
  mcpTokenSecret?: string;
  mcpTokenTtlSeconds?: number;
  mcpRefreshEnabled?: boolean;
  mcpRefreshTtlSeconds?: number;
  mcpRefreshMaxTtlSeconds?: number;
  readSecret?: string;
  writeSecret?: string;
  publicUrl?: string | null;
  /** Mounts the REST data API (default true). */
  restApiEnabled?: boolean;
  /** `API_KEYS` entries (default none). */
  apiKeys?: ApiKey[];
}

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function makeEnv(overrides: TestEnvOverrides = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), 'zyke-sync-test-'));
  return {
    port: 0,
    databaseUrl: `file:${join(dir, 'sync.db')}`,
    readSecret: overrides.readSecret ?? 'read-test-secret',
    writeSecret: overrides.writeSecret ?? 'write-test-secret',
    publicUrl: overrides.publicUrl ?? null,
    mcp:
      overrides.mcpEnabled === false
        ? null
        : {
            clientId: overrides.mcpClientId ?? 'test-client',
            tokenSecret: overrides.mcpTokenSecret ?? 'token-signing-secret',
            tokenTtlSeconds: overrides.mcpTokenTtlSeconds ?? 3600,
            refreshEnabled: overrides.mcpRefreshEnabled ?? true,
            refreshTtlSeconds: overrides.mcpRefreshTtlSeconds ?? 2592000,
            refreshMaxTtlSeconds: overrides.mcpRefreshMaxTtlSeconds ?? 7776000,
          },
    restApi: overrides.restApiEnabled === false ? null : { apiKeys: overrides.apiKeys ?? [] },
  };
}

export async function startTestApp(overrides: TestEnvOverrides = {}): Promise<TestContext> {
  const env = makeEnv(overrides);
  const db = createDb(env.databaseUrl);
  await runMigrations(db);
  const app: Hono = buildApp(db, env);

  return new Promise<TestContext>((resolve) => {
    // Bound to 127.0.0.1, the address the tests call: a server on every
    // interface can get a port another process already holds on 127.0.0.1,
    // and the tests would then reach that process instead.
    const srv: ServerType = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
      const url = `http://127.0.0.1:${info.port}`;
      resolve({
        url,
        db,
        env,
        close: () =>
          new Promise<void>((res, rej) => {
            srv.close((err) => (err ? rej(err) : res()));
          }),
      });
    });
  });
}

export async function obtainToken(
  url: string,
  clientId: string,
  clientSecret: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${url}/mcp/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

export async function callMcp(
  url: string,
  token: string,
  method: string,
  params?: unknown,
  id: number = 1,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: new Headers([
      ['content-type', 'application/json'],
      ['authorization', `Bearer ${token}`],
    ]),
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}
