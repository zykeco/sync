import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { McpEnv } from '../../src/env.js';
import { grantClientCredentials, issueToken, verifyToken } from '../../src/mcp/oauth.js';

function env(overrides: Partial<McpEnv> = {}): McpEnv {
  return {
    clientId: 'cid-abc',
    tokenSecret: 'super-secret-key',
    tokenTtlSeconds: 60,
    ...overrides,
  };
}

describe('issueToken / verifyToken', () => {
  it('issues a verifiable token', () => {
    const e = env();
    const { accessToken, expiresIn } = issueToken(e);
    assert.equal(expiresIn, 60);
    const r = verifyToken(accessToken, e);
    assert.equal(r.ok, true);
  });

  it('rejects malformed tokens', () => {
    const e = env();
    assert.deepEqual(verifyToken('', e), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyToken('not-a-token', e), { ok: false, reason: 'malformed' });
    assert.deepEqual(verifyToken('aaa.bbb', e), { ok: false, reason: 'malformed' });
  });

  it('rejects tokens with a tampered payload', () => {
    const e = env();
    const { accessToken } = issueToken(e);
    const dot = accessToken.indexOf('.');
    // flip one character in the payload portion
    const flipped =
      accessToken.slice(0, dot - 1) +
      (accessToken[dot - 1] === 'A' ? 'B' : 'A') +
      accessToken.slice(dot);
    const r = verifyToken(flipped, e);
    assert.equal(r.ok, false);
  });

  it('rejects tokens signed with a different secret', () => {
    const e = env({ tokenSecret: 'one' });
    const other = env({ tokenSecret: 'two' });
    const { accessToken } = issueToken(e);
    const r = verifyToken(accessToken, other);
    assert.deepEqual(r, { ok: false, reason: 'bad_signature' });
  });

  it('rejects expired tokens', () => {
    const e = env({ tokenTtlSeconds: 1 });
    const issuedAt = 1_000_000_000_000;
    const { accessToken } = issueToken(e, issuedAt);
    const r = verifyToken(accessToken, e, issuedAt + 2_000);
    assert.deepEqual(r, { ok: false, reason: 'expired' });
  });

  it('two tokens issued in quick succession are different', () => {
    const e = env();
    const a = issueToken(e).accessToken;
    const b = issueToken(e).accessToken;
    assert.notEqual(a, b);
  });
});

describe('grantClientCredentials', () => {
  const readSecret = 'the-read-secret';

  it('issues a token on valid client_credentials', () => {
    const r = grantClientCredentials(
      { clientId: 'cid-abc', clientSecret: readSecret, grantType: 'client_credentials' },
      env(),
      readSecret,
    );
    assert.equal(r.ok, true);
    if (r.ok) assert.match(r.token.accessToken, /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
  });

  it('rejects unsupported grant types', () => {
    const r = grantClientCredentials(
      { clientId: 'cid-abc', clientSecret: readSecret, grantType: 'password' },
      env(),
      readSecret,
    );
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.status, 400);
      assert.equal(r.error, 'unsupported_grant_type');
    }
  });

  it('rejects wrong client_id', () => {
    const r = grantClientCredentials(
      { clientId: 'wrong', clientSecret: readSecret, grantType: 'client_credentials' },
      env(),
      readSecret,
    );
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.status, 401);
      assert.equal(r.error, 'invalid_client');
    }
  });

  it('rejects wrong client_secret', () => {
    const r = grantClientCredentials(
      { clientId: 'cid-abc', clientSecret: 'nope', grantType: 'client_credentials' },
      env(),
      readSecret,
    );
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.status, 401);
      assert.equal(r.error, 'invalid_client');
    }
  });

  it('rejects empty creds with invalid_request', () => {
    const r = grantClientCredentials(
      { clientId: '', clientSecret: '', grantType: 'client_credentials' },
      env(),
      readSecret,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_request');
  });
});
