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
  'REST_API_ENABLED',
  'API_KEYS',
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
    REST_API_ENABLED: undefined,
    API_KEYS: undefined,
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

describe('loadEnv: REST data API', () => {
  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    saved.clear();
  });

  const A = 'a'.repeat(32);
  const B = 'c'.repeat(40) + '==';

  it('is on by default, with no extra keys', () => {
    baseValid();
    assert.deepEqual(loadEnv().restApi, { apiKeys: [] });
  });

  it('is off with REST_API_ENABLED=false in any case, trimmed', () => {
    for (const value of ['false', 'FALSE', 'False', ' false ', 'false\n']) {
      baseValid({ REST_API_ENABLED: value });
      assert.equal(loadEnv().restApi, null, JSON.stringify(value));
    }
  });

  it('is on with REST_API_ENABLED=true in any case, or unset, or empty', () => {
    for (const value of ['true', 'TRUE', ' True ', undefined, '', '  ']) {
      baseValid({ REST_API_ENABLED: value });
      assert.deepEqual(loadEnv().restApi, { apiKeys: [] }, JSON.stringify(value));
    }
  });

  it('fails startup for any other REST_API_ENABLED value', () => {
    for (const value of ['0', 'no', 'off', 'yes', '1', 'fals', 'true false']) {
      baseValid({ REST_API_ENABLED: value });
      assert.throws(() => loadEnv(), /REST_API_ENABLED must be true or false/, value);
    }
  });

  it('parses name:secret pairs and trims blanks', () => {
    baseValid({ API_KEYS: ` grafana:${A} , backup.check-1:${B},, ` });
    assert.deepEqual(loadEnv().restApi?.apiKeys, [
      { name: 'grafana', secret: A, scopes: ['data:read'] },
      { name: 'backup.check-1', secret: B, scopes: ['data:read'] },
    ]);
  });

  it('limits an entry with a third part to its groups, in group order', () => {
    baseValid({ API_KEYS: `coach:${A}:activity|sleep, grafana:${B}` });
    assert.deepEqual(loadEnv().restApi?.apiKeys, [
      { name: 'coach', secret: A, scopes: ['data:read:sleep', 'data:read:activity'] },
      { name: 'grafana', secret: B, scopes: ['data:read'] },
    ]);
  });

  it('accepts every optional group, trims blanks and drops a repeated group', () => {
    const groups = 'scores|heart|heart_rate_minute|sleep|stress|activity|body|logs|assessment';
    baseValid({ API_KEYS: `all:${A}:${groups}, one:${B}: sleep | sleep ` });
    assert.deepEqual(loadEnv().restApi?.apiKeys, [
      {
        name: 'all',
        secret: A,
        scopes: groups.split('|').map((g) => `data:read:${g}`),
      },
      { name: 'one', secret: B, scopes: ['data:read:sleep'] },
    ]);
  });

  it('rejects an unknown group, basics and an empty group list, naming the entry', () => {
    rejects(`coach:${A}:sleep|sleeep`, /entry coach: unknown group sleeep; use scores, /, A);
    rejects(
      `coach:${A}:basics`,
      /entry coach: unknown group basics; .*basics is always included/,
      A,
    );
    rejects(`coach:${A}:`, /entry coach: list the groups after the second colon/, A);
    rejects(`coach:${A}:sleep||activity`, /entry coach: list the groups/, A);
  });

  it('never prints a secret written where the groups go', () => {
    rejects(`coach:${A}:${B}`, /entry coach: unknown group; use /, B);
  });

  it('rejects an entry with more than three parts, without printing it', () => {
    rejects(
      `coach:${A}:sleep:activity`,
      /entry 1 is not in the form name:secret or name:secret:groups/,
      A,
    );
  });

  it('ignores API_KEYS while the REST API is off', () => {
    baseValid({ REST_API_ENABLED: 'false', API_KEYS: 'broken' });
    assert.equal(loadEnv().restApi, null);
  });

  /** Asserts the error and that its message never contains the secret. */
  function rejects(apiKeys: string, pattern: RegExp, secret?: string): void {
    baseValid({ API_KEYS: apiKeys });
    assert.throws(
      () => loadEnv(),
      (err: Error) => {
        assert.match(err.message, pattern);
        if (secret) assert.ok(!err.message.includes(secret), err.message);
        return true;
      },
    );
  }

  it('rejects an entry without a colon, without printing it', () => {
    rejects(
      `grafana:${A},justasecretwithoutaname0123456789`,
      /entry 2 is not in the form name:secret/,
      'justasecret',
    );
  });

  it('rejects a short secret, naming the entry but not the secret', () => {
    rejects(
      'grafana:tooshort-secret',
      /entry grafana: the secret must be at least 32 characters \(got 15\)/,
      'tooshort',
    );
  });

  it('rejects a bad or empty name', () => {
    rejects(`:${A}`, /entry 1: the name must be/, A);
    rejects(`my key:${A}`, /entry 1: the name must be/, A);
  });

  it('rejects a duplicate name or secret', () => {
    rejects(`k:${A},k:${'d'.repeat(32)}`, /entry k: the name is used twice/);
    rejects(`k1:${A},k2:${A}`, /entry k2: the secret is used by another entry/, A);
  });

  const MUST_DIFFER =
    /entry k: the secret must differ from READ_SECRET, WRITE_SECRET and MCP_TOKEN_SECRET/;

  it('rejects a key that reuses READ_SECRET or WRITE_SECRET', () => {
    const secret = 'r'.repeat(32);
    baseValid({ READ_SECRET: secret, API_KEYS: `k:${secret}` });
    assert.throws(() => loadEnv(), MUST_DIFFER);
    baseValid({ WRITE_SECRET: secret, API_KEYS: `k:${secret}` });
    assert.throws(() => loadEnv(), MUST_DIFFER);
  });

  it('rejects a key that reuses MCP_TOKEN_SECRET, with MCP on or off', () => {
    const secret = 's'.repeat(40);
    baseValid({ MCP_TOKEN_SECRET: secret, API_KEYS: `k:${secret}` });
    assert.throws(() => loadEnv(), MUST_DIFFER);
    baseValid({ MCP_ENABLED: 'false', MCP_TOKEN_SECRET: secret, API_KEYS: `k:${secret}` });
    assert.throws(() => loadEnv(), MUST_DIFFER);
    baseValid({ MCP_ENABLED: 'false', MCP_TOKEN_SECRET: undefined, API_KEYS: `k:${secret}` });
    assert.equal(loadEnv().restApi?.apiKeys.length, 1);
  });

  it('accepts every RFC 6750 token character in a secret', () => {
    const secret = 'Az09-._~+/'.repeat(4) + '==';
    baseValid({ API_KEYS: `k:${secret}` });
    assert.deepEqual(loadEnv().restApi?.apiKeys, [{ name: 'k', secret, scopes: ['data:read'] }]);
  });

  it('rejects a secret that is not one header-safe token, without printing it', () => {
    const half = 'h'.repeat(20);
    for (const secret of [
      `${half} ${half}`,
      `${half}\t${half}`,
      `${half}"${half}`,
      `${half}=x${half}`,
    ]) {
      rejects(`k:${secret}`, /entry k: the secret must be one token/, half);
    }
  });
});
