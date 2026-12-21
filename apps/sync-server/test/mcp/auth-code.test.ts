import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { OPTIONAL_SHARING_GROUPS } from '@zykeco/sync-protocol';

import { callMcp, startTestApp, type TestContext } from '../helpers.js';

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makePkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

async function registerClient(
  url: string,
  redirectUris: string[],
  clientName?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${url}/mcp/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: redirectUris,
      ...(clientName ? { client_name: clientName } : {}),
    }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Every group checked, as the consent page pre-checks them without a requested scope. */
const ALL_GROUPS = OPTIONAL_SHARING_GROUPS.map((g): [string, string] => ['groups', g]);

async function submitConsent(
  url: string,
  fields: Record<string, string>,
  groups: [string, string][] = ALL_GROUPS,
): Promise<Response> {
  return fetch(`${url}/mcp/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams([...Object.entries(fields), ...groups]).toString(),
    redirect: 'manual',
  });
}

async function exchangeCode(
  url: string,
  body: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${url}/mcp/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('MCP authorization_code + PKCE flow', () => {
  let ctx: TestContext;
  const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

  before(async () => {
    ctx = await startTestApp();
  });

  after(async () => {
    await ctx.close();
  });

  it('rejects /register with non-https redirect_uri', async () => {
    const r = await registerClient(ctx.url, ['http://evil.example.com/cb']);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'invalid_redirect_uri');
  });

  it('accepts /register for https redirect + loopback', async () => {
    const r = await registerClient(ctx.url, [REDIRECT, 'http://127.0.0.1:8765/cb'], 'Test Client');
    assert.equal(r.status, 201);
    assert.match(r.body.client_id as string, /^mcp_[A-Za-z0-9_-]+$/);
    assert.equal(r.body.token_endpoint_auth_method, 'none');
    assert.deepEqual(r.body.grant_types, ['authorization_code', 'refresh_token']);
  });

  it('full happy-path: register → authorize → token → MCP call', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT], 'Happy Path');
    const clientId = reg.body.client_id as string;
    const { verifier, challenge } = makePkce();

    // Submit the consent form with the correct read secret.
    const consentRes = await submitConsent(ctx.url, {
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      state: 'opaque-state-xyz',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      password: ctx.env.readSecret,
    });
    assert.equal(consentRes.status, 302);
    const loc = consentRes.headers.get('location') ?? '';
    const parsed = new URL(loc);
    assert.equal(`${parsed.protocol}//${parsed.host}${parsed.pathname}`, REDIRECT);
    assert.equal(parsed.searchParams.get('state'), 'opaque-state-xyz');
    const code = parsed.searchParams.get('code');
    assert.ok(code, 'expected code in redirect');

    // Exchange the code for an access token.
    const tok = await exchangeCode(ctx.url, {
      grant_type: 'authorization_code',
      code: code!,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    assert.equal(tok.status, 200);
    assert.match(tok.body.access_token as string, /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
    assert.equal(tok.body.token_type, 'Bearer');
    assert.match(tok.body.refresh_token as string, /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);

    // Use the token against the MCP endpoint.
    const initRes = await callMcp(ctx.url, tok.body.access_token as string, 'initialize');
    assert.equal(initRes.status, 200);
    assert.ok((initRes.body.result as Record<string, unknown>).protocolVersion);
  });

  it('refresh_token grant: renews access without re-consent and re-issues the refresh token', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT], 'Refresh Path');
    const clientId = reg.body.client_id as string;
    const { verifier, challenge } = makePkce();

    const consentRes = await submitConsent(ctx.url, {
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: '',
      password: ctx.env.readSecret,
    });
    const code = new URL(consentRes.headers.get('location') ?? '').searchParams.get('code')!;

    const tok = await exchangeCode(ctx.url, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    const refreshToken = tok.body.refresh_token as string;
    assert.ok(refreshToken);

    // Exchange the refresh token for a fresh access token.
    const refreshed = await exchangeCode(ctx.url, {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
    });
    assert.equal(refreshed.status, 200);
    assert.match(refreshed.body.access_token as string, /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
    // Re-issuance: a new refresh token is returned and differs from the old one.
    assert.ok(refreshed.body.refresh_token);
    assert.notEqual(refreshed.body.refresh_token, refreshToken);

    // The freshly minted access token works against the MCP endpoint.
    const initRes = await callMcp(ctx.url, refreshed.body.access_token as string, 'initialize');
    assert.equal(initRes.status, 200);
  });

  it('refresh_token grant rejects a client_id that does not own the token', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT], 'Refresh Mismatch');
    const clientId = reg.body.client_id as string;
    const { verifier, challenge } = makePkce();
    const consentRes = await submitConsent(ctx.url, {
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: '',
      password: ctx.env.readSecret,
    });
    const code = new URL(consentRes.headers.get('location') ?? '').searchParams.get('code')!;
    const tok = await exchangeCode(ctx.url, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });

    const bad = await exchangeCode(ctx.url, {
      grant_type: 'refresh_token',
      client_id: 'mcp_someone_else',
      refresh_token: tok.body.refresh_token as string,
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'invalid_grant');
  });

  it('rejects authorize for unknown client_id', async () => {
    const { challenge } = makePkce();
    const res = await fetch(
      `${ctx.url}/mcp/authorize?${new URLSearchParams({
        client_id: 'mcp_unknown',
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 's',
      }).toString()}`,
      { redirect: 'manual' },
    );
    assert.equal(res.status, 400);
  });

  it('rejects authorize with non-registered redirect_uri', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT]);
    const { challenge } = makePkce();
    const res = await fetch(
      `${ctx.url}/mcp/authorize?${new URLSearchParams({
        client_id: reg.body.client_id as string,
        redirect_uri: 'https://evil.example.com/cb',
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }).toString()}`,
      { redirect: 'manual' },
    );
    assert.equal(res.status, 400);
  });

  it('redirects with error= when PKCE is missing', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT]);
    const res = await fetch(
      `${ctx.url}/mcp/authorize?${new URLSearchParams({
        client_id: reg.body.client_id as string,
        redirect_uri: REDIRECT,
        response_type: 'code',
        state: 'st',
      }).toString()}`,
      { redirect: 'manual' },
    );
    assert.equal(res.status, 302);
    const loc = new URL(res.headers.get('location') ?? '');
    assert.equal(loc.searchParams.get('error'), 'invalid_request');
    assert.equal(loc.searchParams.get('state'), 'st');
  });

  it('renders consent page with 200 + HTML for a valid GET', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT]);
    const { challenge } = makePkce();
    const res = await fetch(
      `${ctx.url}/mcp/authorize?${new URLSearchParams({
        client_id: reg.body.client_id as string,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'abc',
      }).toString()}`,
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    const html = await res.text();
    assert.match(html, /Authorize MCP access/);
    assert.match(html, new RegExp(REDIRECT.replace(/\//g, '\\/')));
  });

  it('rejects wrong password by re-rendering consent with 401', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT]);
    const { challenge } = makePkce();
    const res = await submitConsent(ctx.url, {
      client_id: reg.body.client_id as string,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: '',
      password: 'wrong-password',
    });
    assert.equal(res.status, 401);
    assert.match(await res.text(), /Invalid read secret/);
  });

  it('rejects token exchange when PKCE verifier does not match', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT]);
    const clientId = reg.body.client_id as string;
    const { challenge } = makePkce();
    const consentRes = await submitConsent(ctx.url, {
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: '',
      password: ctx.env.readSecret,
    });
    const code = new URL(consentRes.headers.get('location') ?? '').searchParams.get('code')!;

    const tok = await exchangeCode(ctx.url, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      // Different verifier — won't match the challenge committed at consent time.
      code_verifier: b64url(randomBytes(48)),
    });
    assert.equal(tok.status, 400);
    assert.equal(tok.body.error, 'invalid_grant');
  });

  it('rejects re-use of an authorization code', async () => {
    const reg = await registerClient(ctx.url, [REDIRECT]);
    const clientId = reg.body.client_id as string;
    const { verifier, challenge } = makePkce();
    const consentRes = await submitConsent(ctx.url, {
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: '',
      password: ctx.env.readSecret,
    });
    const code = new URL(consentRes.headers.get('location') ?? '').searchParams.get('code')!;

    const first = await exchangeCode(ctx.url, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    assert.equal(first.status, 200);

    const replay = await exchangeCode(ctx.url, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    assert.equal(replay.status, 400);
    assert.equal(replay.body.error, 'invalid_grant');
  });
});
