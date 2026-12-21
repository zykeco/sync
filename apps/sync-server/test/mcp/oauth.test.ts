import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';

import { createAuthStore } from '../../src/mcp/auth-store.js';
import type { McpEnv } from '../../src/env.js';
import {
  grantAuthorizationCode,
  grantClientCredentials,
  grantRefreshToken,
  issueRefreshToken,
  issueToken,
  pkceS256Challenge,
  verifyRefreshToken,
  verifyToken,
} from '../../src/mcp/oauth.js';

/**
 * Build a refresh-token-shaped string (`b64url(JSON).hmacHex`) with an arbitrary
 * payload, signed with `secret`. Used to forge signature-valid but
 * contract-invalid payloads (wrong version, empty jti, …) that real issuance
 * would never produce.
 */
function signForeignRefreshPayload(payload: Record<string, unknown>, secret: string): string {
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(Buffer.from(b64)).digest('hex');
  return `${b64}.${sig}`;
}

function env(overrides: Partial<McpEnv> = {}): McpEnv {
  return {
    clientId: 'cid-abc',
    tokenSecret: 'super-secret-key',
    tokenTtlSeconds: 60,
    refreshEnabled: true,
    refreshTtlSeconds: 2592000,
    refreshMaxTtlSeconds: 7776000,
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

describe('pkceS256Challenge', () => {
  it('matches the RFC 7636 example', () => {
    // RFC 7636 Appendix B
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    assert.equal(pkceS256Challenge(verifier), challenge);
  });
});

describe('grantAuthorizationCode', () => {
  const env0: McpEnv = {
    clientId: 'env-client',
    tokenSecret: 'sig-secret',
    tokenTtlSeconds: 60,
    refreshEnabled: true,
    refreshTtlSeconds: 2592000,
    refreshMaxTtlSeconds: 7776000,
  };
  const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

  function setup(): {
    store: ReturnType<typeof createAuthStore>;
    code: string;
    verifier: string;
    clientId: string;
  } {
    const store = createAuthStore();
    const c = store.registerClient({ redirectUris: [REDIRECT] });
    const verifier = 'a'.repeat(64);
    const challenge = pkceS256Challenge(verifier);
    const code = store.issueCode({
      clientId: c.clientId,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      scopes: null,
    });
    return { store, code, verifier, clientId: c.clientId };
  }

  it('exchanges a valid code + verifier for a token', () => {
    const { store, code, verifier, clientId } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'authorization_code',
        code,
        clientId,
        redirectUri: REDIRECT,
        codeVerifier: verifier,
      },
      env0,
      store,
    );
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.ok(r.token.refreshToken, 'auth_code grant returns a refresh token');
      const rv = verifyRefreshToken(r.token.refreshToken!, env0);
      assert.equal(rv.ok, true);
      if (rv.ok) assert.equal(rv.clientId, clientId);
    }
  });

  it('omits the refresh token when refresh is disabled', () => {
    const { store, code, verifier, clientId } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'authorization_code',
        code,
        clientId,
        redirectUri: REDIRECT,
        codeVerifier: verifier,
      },
      { ...env0, refreshEnabled: false },
      store,
    );
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.token.refreshToken, undefined);
  });

  it('rejects mismatched code_verifier', () => {
    const { store, code, clientId } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'authorization_code',
        code,
        clientId,
        redirectUri: REDIRECT,
        codeVerifier: 'b'.repeat(64),
      },
      env0,
      store,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_grant');
  });

  it('rejects mismatched client_id', () => {
    const { store, code, verifier } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'authorization_code',
        code,
        clientId: 'someone-else',
        redirectUri: REDIRECT,
        codeVerifier: verifier,
      },
      env0,
      store,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_grant');
  });

  it('rejects mismatched redirect_uri', () => {
    const { store, code, verifier, clientId } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'authorization_code',
        code,
        clientId,
        redirectUri: 'https://elsewhere.example.com/cb',
        codeVerifier: verifier,
      },
      env0,
      store,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_grant');
  });

  it('rejects malformed code_verifier', () => {
    const { store, code, clientId } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'authorization_code',
        code,
        clientId,
        redirectUri: REDIRECT,
        codeVerifier: 'too-short',
      },
      env0,
      store,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_grant');
  });

  it('rejects unsupported grant_type', () => {
    const { store, code, verifier, clientId } = setup();
    const r = grantAuthorizationCode(
      {
        grantType: 'password',
        code,
        clientId,
        redirectUri: REDIRECT,
        codeVerifier: verifier,
      },
      env0,
      store,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'unsupported_grant_type');
  });
});

describe('issueRefreshToken / verifyRefreshToken', () => {
  it('issues a verifiable, client-bound refresh token', () => {
    const e = env();
    const rt = issueRefreshToken(e, 'client-xyz');
    const r = verifyRefreshToken(rt, e);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.clientId, 'client-xyz');
  });

  it('rejects a refresh token signed with a different secret', () => {
    const rt = issueRefreshToken(env({ tokenSecret: 'one' }), 'c');
    const r = verifyRefreshToken(rt, env({ tokenSecret: 'two' }));
    assert.deepEqual(r, { ok: false, reason: 'bad_signature' });
  });

  it('rejects a tampered refresh payload', () => {
    const e = env();
    const rt = issueRefreshToken(e, 'c');
    const dot = rt.indexOf('.');
    const flipped = rt.slice(0, dot - 1) + (rt[dot - 1] === 'A' ? 'B' : 'A') + rt.slice(dot);
    const r = verifyRefreshToken(flipped, e);
    assert.equal(r.ok, false);
  });

  it('rejects an expired refresh token', () => {
    const e = env({ refreshTtlSeconds: 10 });
    const issuedAt = 1_000_000_000_000;
    const rt = issueRefreshToken(e, 'c', issuedAt);
    const r = verifyRefreshToken(rt, e, issuedAt + 20_000);
    assert.deepEqual(r, { ok: false, reason: 'expired' });
  });

  it('caps the sliding expiry at the absolute max', () => {
    // refreshTtl (100) would exceed the inherited cap; exp should clamp to it.
    const e = env({ refreshTtlSeconds: 100 });
    const now = 1_000_000_000_000;
    const capAt = Math.floor(now / 1000) + 30; // cap 30s out
    const rt = issueRefreshToken(e, 'c', now, capAt);
    // valid just before the cap...
    assert.equal(verifyRefreshToken(rt, e, now + 29_000).ok, true);
    // ...expired at/after the cap, despite the 100s TTL.
    assert.deepEqual(verifyRefreshToken(rt, e, now + 31_000), {
      ok: false,
      reason: 'expired',
    });
  });

  it('does not accept an access token as a refresh token (and vice versa)', () => {
    const e = env();
    const access = issueToken(e).accessToken;
    assert.equal(verifyRefreshToken(access, e).ok, false);
    const refresh = issueRefreshToken(e, 'c');
    assert.equal(verifyToken(refresh, e).ok, false);
  });
});

describe('grantRefreshToken', () => {
  it('exchanges a refresh token for a new access token + re-issued refresh token', () => {
    const e = env();
    const rt = issueRefreshToken(e, 'client-1');
    const r = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'client-1' },
      e,
    );
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.ok(r.token.accessToken);
      assert.equal(verifyToken(r.token.accessToken, e).ok, true);
      assert.ok(r.token.refreshToken, 're-issues a refresh token');
      assert.notEqual(r.token.refreshToken, rt);
      assert.equal(verifyRefreshToken(r.token.refreshToken!, e).ok, true);
    }
  });

  it('DESIGN: the presented refresh token stays valid after re-issue (stateless, no reuse-detection)', () => {
    // This documents the deliberate stateless tradeoff: re-issue is NOT
    // reuse-detected rotation, so the old token can still be replayed until its
    // own exp. If we ever add jti persistence, this test should flip to assert
    // the old token is rejected.
    const e = env();
    const rt = issueRefreshToken(e, 'client-1');
    const first = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'client-1' },
      e,
    );
    assert.equal(first.ok, true);
    // Replay the ORIGINAL token again — still accepted by design.
    const replay = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'client-1' },
      e,
    );
    assert.equal(replay.ok, true);
  });

  it('keeps working after a server restart (no stored client needed)', () => {
    // Simulate restart: a brand-new env with the SAME signing secret, but no
    // shared auth store / client registry.
    const issuing = env();
    const rt = issueRefreshToken(issuing, 'client-1');
    const afterRestart = env({ tokenSecret: issuing.tokenSecret });
    const r = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'client-1' },
      afterRestart,
    );
    assert.equal(r.ok, true);
  });

  it('rejects a client_id that does not match the token binding', () => {
    const e = env();
    const rt = issueRefreshToken(e, 'client-1');
    const r = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'attacker' },
      e,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_grant');
  });

  it('rejects when refresh is disabled', () => {
    const e = env({ refreshEnabled: false });
    const rt = issueRefreshToken(env(), 'client-1');
    const r = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'client-1' },
      e,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'unsupported_grant_type');
  });

  it('rejects the wrong grant_type', () => {
    const e = env();
    const rt = issueRefreshToken(e, 'client-1');
    const r = grantRefreshToken(
      { grantType: 'authorization_code', refreshToken: rt, clientId: 'client-1' },
      e,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'unsupported_grant_type');
  });

  it('rejects a missing refresh token', () => {
    const e = env();
    const r = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: '', clientId: 'client-1' },
      e,
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.error, 'invalid_request');
  });

  it('re-issued refresh token inherits the original absolute cap', () => {
    const e = env({ refreshTtlSeconds: 100 });
    const now = 1_000_000_000_000;
    const capAt = Math.floor(now / 1000) + 50;
    const rt = issueRefreshToken(e, 'c', now, capAt);
    const r = grantRefreshToken(
      { grantType: 'refresh_token', refreshToken: rt, clientId: 'c' },
      e,
      now + 10_000,
    );
    assert.equal(r.ok, true);
    if (r.ok) {
      // The re-issued token must still expire at the original cap, not 100s later.
      assert.equal(verifyRefreshToken(r.token.refreshToken!, e, now + 51_000).ok, false);
    }
  });

  it('rejects a refresh token with an unknown version', () => {
    // A v:2 payload signed with the right key must still be rejected so the
    // payload contract can evolve without silently accepting old/new shapes.
    const e = env();
    const forged = signForeignRefreshPayload(
      { v: 2, typ: 'refresh', cid: 'c', jti: 'x', exp: 9_999_999_999, max: 9_999_999_999 },
      e.tokenSecret,
    );
    assert.deepEqual(verifyRefreshToken(forged, e), { ok: false, reason: 'malformed' });
  });

  it('rejects a refresh token with an empty jti', () => {
    const e = env();
    const forged = signForeignRefreshPayload(
      { v: 1, typ: 'refresh', cid: 'c', jti: '', exp: 9_999_999_999, max: 9_999_999_999 },
      e.tokenSecret,
    );
    assert.deepEqual(verifyRefreshToken(forged, e), { ok: false, reason: 'malformed' });
  });
});
