import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { loadEnv } from '../src/env.js';

// Keys this suite mutates; snapshotted/restored around every test so cases
// don't leak into each other or the rest of the run.
const KEYS = [
  'READ_SECRET',
  'WRITE_SECRET',
  'MCP_ENABLED',
  'MCP_CLIENT_ID',
  'MCP_TOKEN_SECRET',
  'MCP_TOKEN_TTL_SECONDS',
  'MCP_REFRESH_ENABLED',
  'MCP_REFRESH_TTL_SECONDS',
  'MCP_REFRESH_MAX_TTL_SECONDS',
] as const;

const saved = new Map<string, string | undefined>();

function setEnv(vars: Record<string, string | undefined>): void {
  for (const k of KEYS) {
    if (!saved.has(k)) saved.set(k, process.env[k]);
  }
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function baseValid(extra: Record<string, string | undefined> = {}): void {
  setEnv({
    READ_SECRET: 'r',
    WRITE_SECRET: 'w',
    MCP_ENABLED: 'true',
    MCP_CLIENT_ID: 'cid',
    MCP_TOKEN_SECRET: 'x'.repeat(32),
    MCP_TOKEN_TTL_SECONDS: undefined,
    MCP_REFRESH_ENABLED: undefined,
    MCP_REFRESH_TTL_SECONDS: undefined,
    MCP_REFRESH_MAX_TTL_SECONDS: undefined,
    ...extra,
  });
}

describe('loadEnv — MCP TTL validation', () => {
  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    saved.clear();
  });

  it('applies defaults when refresh TTLs are unset', () => {
    baseValid();
    const env = loadEnv();
    assert.ok(env.mcp);
    assert.equal(env.mcp!.refreshTtlSeconds, 2592000);
    assert.equal(env.mcp!.refreshMaxTtlSeconds, 7776000);
    assert.equal(env.mcp!.tokenTtlSeconds, 3600);
  });

  it('accepts valid custom TTLs', () => {
    baseValid({ MCP_REFRESH_TTL_SECONDS: '3600', MCP_REFRESH_MAX_TTL_SECONDS: '7200' });
    const env = loadEnv();
    assert.equal(env.mcp!.refreshTtlSeconds, 3600);
    assert.equal(env.mcp!.refreshMaxTtlSeconds, 7200);
  });

  it('rejects a non-integer refresh TTL', () => {
    baseValid({ MCP_REFRESH_TTL_SECONDS: 'abc' });
    assert.throws(() => loadEnv(), /MCP_REFRESH_TTL_SECONDS must be a positive integer/);
  });

  it('rejects a zero / negative refresh TTL', () => {
    baseValid({ MCP_REFRESH_TTL_SECONDS: '0' });
    assert.throws(() => loadEnv(), /MCP_REFRESH_TTL_SECONDS must be a positive integer/);
    baseValid({ MCP_REFRESH_TTL_SECONDS: '-5' });
    assert.throws(() => loadEnv(), /MCP_REFRESH_TTL_SECONDS must be a positive integer/);
  });

  it('rejects a fractional refresh TTL', () => {
    baseValid({ MCP_REFRESH_TTL_SECONDS: '1.5' });
    assert.throws(() => loadEnv(), /MCP_REFRESH_TTL_SECONDS must be a positive integer/);
  });

  it('rejects max < ttl', () => {
    baseValid({ MCP_REFRESH_TTL_SECONDS: '7200', MCP_REFRESH_MAX_TTL_SECONDS: '3600' });
    assert.throws(() => loadEnv(), /must be >= MCP_REFRESH_TTL_SECONDS/);
  });

  it('rejects an invalid access-token TTL', () => {
    baseValid({ MCP_TOKEN_TTL_SECONDS: 'nope' });
    assert.throws(() => loadEnv(), /MCP_TOKEN_TTL_SECONDS must be a positive integer/);
  });

  it('skips MCP TTL validation entirely when MCP is disabled', () => {
    // Bad TTL is irrelevant if the MCP mount is off.
    baseValid({ MCP_ENABLED: 'false', MCP_REFRESH_TTL_SECONDS: 'garbage' });
    const env = loadEnv();
    assert.equal(env.mcp, null);
  });

  it('rejects a too-short MCP_TOKEN_SECRET', () => {
    baseValid({ MCP_TOKEN_SECRET: 'short' });
    assert.throws(() => loadEnv(), /MCP_TOKEN_SECRET must be at least 32 characters/);
  });

  it('accepts a 32-char MCP_TOKEN_SECRET', () => {
    baseValid({ MCP_TOKEN_SECRET: 'a'.repeat(32) });
    const env = loadEnv();
    assert.equal(env.mcp!.tokenSecret.length, 32);
  });

  it('does not validate the secret length when MCP is disabled', () => {
    baseValid({ MCP_ENABLED: 'false', MCP_TOKEN_SECRET: 'short' });
    assert.equal(loadEnv().mcp, null);
  });
});
