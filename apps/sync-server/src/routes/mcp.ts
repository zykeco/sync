import { timingSafeEqual } from 'node:crypto';

import { accessOfScopes, type Scope } from '@zykeco/data-api';
import {
  accessOfGroups,
  accessOfManifest,
  FULL_ACCESS,
  intersectAccess,
} from '@zykeco/sync-protocol';
import { Hono } from 'hono';

import type { Env, McpEnv } from '../env.js';
import { createAuthStore, type AuthStore, type RegisteredClient } from '../mcp/auth-store.js';
import { renderConsent } from '../mcp/consent.js';
import {
  grantAuthorizationCode,
  grantClientCredentials,
  grantRefreshToken,
  verifyToken,
} from '../mcp/oauth.js';
import { createPreferencesResolver, type PreferencesResolver } from '../mcp/preferences.js';
import { approvedScopes, consentGroups, MCP_SCOPES_SUPPORTED } from '../mcp/scopes.js';
import { createMcpServer, type McpServer } from '../mcp/server.js';
import { buildTools } from '../mcp/tools.js';
import type { Db } from '../db/client.js';
import { readSharingPolicyOf } from '../sharing/policy.js';

export interface McpDeps {
  db: Db;
  env: Env;
  mcp: McpEnv;
  authStore?: AuthStore;
}

export interface McpAppRoutes {
  mcp: Hono;
  discovery: Hono;
}

interface RequestLike {
  url: string;
  header(name: string): string | undefined;
}

/**
 * Derive the public-facing issuer URL.
 *
 * Order of precedence:
 *   1. `PUBLIC_URL` env var (the recommended, foolproof setting for
 *      production: e.g. `https://sync.example.com`).
 *   2. `X-Forwarded-Proto` + `X-Forwarded-Host` from the proxy.
 *   3. The request URL on the Node socket.
 *
 * Operators running behind a TLS-terminating proxy should set `PUBLIC_URL`.
 */
function issuerFrom(req: RequestLike, publicUrl: string | null): string {
  if (publicUrl) return publicUrl;
  const u = new URL(req.url);
  const fwdProto = req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const fwdHost = req.header('x-forwarded-host')?.split(',')[0]?.trim();
  const proto = fwdProto || u.protocol.replace(':', '');
  const host = fwdHost || u.host;
  return `${proto}://${host}`;
}

function authMetadata(issuer: string, refreshEnabled: boolean): Record<string, unknown> {
  const grantTypes = ['authorization_code', 'client_credentials'];
  if (refreshEnabled) grantTypes.push('refresh_token');
  return {
    issuer,
    authorization_endpoint: `${issuer}/mcp/authorize`,
    token_endpoint: `${issuer}/mcp/oauth/token`,
    registration_endpoint: `${issuer}/mcp/register`,
    grant_types_supported: grantTypes,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [...MCP_SCOPES_SUPPORTED],
  };
}

function resourceMetadata(issuer: string): Record<string, unknown> {
  return {
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: [...MCP_SCOPES_SUPPORTED],
  };
}

/**
 * The MCP server of one request: tools, `tools/list` and the `initialize`
 * instructions under the connection's effective access, the stored sharing
 * manifest intersected with the token's scopes (null: everything). Built per
 * request, so a sharing change applies to the next call.
 */
export async function mcpServerFor(
  db: Db,
  preferences: PreferencesResolver,
  scopes: readonly Scope[] | null,
): Promise<McpServer> {
  const { manifest } = await readSharingPolicyOf(db);
  // A token's scopes are always data scopes (`parseScopeParam`); should none be
  // left, the connection reads `basics` only, never everything.
  const granted = scopes === null ? FULL_ACCESS : (accessOfScopes(scopes) ?? accessOfGroups([]));
  const access = intersectAccess(accessOfManifest(manifest), granted);
  const sharing = { manifest, access };
  return createMcpServer(buildTools(db, sharing), { preferences, sharing });
}

/**
 * Build the MCP sub-apps. `mcp` is mounted under `/mcp`; `discovery` is
 * mounted at `/` so RFC 8414 / RFC 9728 `.well-known` URLs sit at the root
 * (which is what most MCP clients — including claude.ai — probe).
 */
export function mcpRoutes(deps: McpDeps): McpAppRoutes {
  const { db, env, mcp } = deps;
  const preferences = createPreferencesResolver(db);
  const store = deps.authStore ?? createAuthStore();
  store.bootstrap(mcp.clientId);

  const app = new Hono();

  // Permissive CORS preflight on every endpoint in the sub-app — browser MCP
  // clients send OPTIONS before POST.
  app.options('*', (c) => {
    addCorsHeaders(c);
    return c.body(null, 204);
  });

  // Kept under `/mcp/oauth/...` for backward compat with older clients.
  app.get('/oauth/.well-known/oauth-authorization-server', (c) => {
    addCorsHeaders(c);
    return c.json(authMetadata(issuerFrom(c.req, env.publicUrl), mcp.refreshEnabled));
  });

  // --- Dynamic Client Registration (RFC 7591) ------------------------------

  app.post('/register', async (c) => {
    addCorsHeaders(c);
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json(
        { error: 'invalid_client_metadata', error_description: 'body must be JSON' },
        400,
      );
    }

    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
      return c.json(
        { error: 'invalid_redirect_uri', error_description: 'redirect_uris is required' },
        400,
      );
    }
    for (const u of redirectUris) {
      if (typeof u !== 'string' || !isAcceptableRedirectUri(u)) {
        return c.json({ error: 'invalid_redirect_uri' }, 400);
      }
    }

    const clientName = typeof body.client_name === 'string' ? body.client_name : null;
    const client = store.registerClient({
      redirectUris: redirectUris as string[],
      clientName,
    });
    return c.json(
      {
        client_id: client.clientId,
        client_id_issued_at: Math.floor(client.createdAt / 1000),
        redirect_uris: client.redirectUris,
        ...(client.clientName ? { client_name: client.clientName } : {}),
        grant_types: mcp.refreshEnabled
          ? ['authorization_code', 'refresh_token']
          : ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    );
  });

  // --- Authorization endpoint (auth code + PKCE) ---------------------------

  app.get('/authorize', async (c) => {
    const q = c.req.query();
    const v = validateAuthorizeParams(q, store);
    if (v.kind === 'fatal') return c.text(`authorization error: ${v.message}`, 400);
    if (v.kind === 'redirect') {
      return c.redirect(
        appendParams(v.redirectUri, {
          error: v.error,
          error_description: v.message,
          state: q.state ?? '',
        }),
        302,
      );
    }
    return c.html(
      renderConsent({
        clientId: v.client.clientId,
        clientName: v.client.clientName,
        redirectUri: q.redirect_uri!,
        state: q.state ?? '',
        codeChallenge: q.code_challenge!,
        codeChallengeMethod: 'S256',
        scope: q.scope ?? '',
        error: null,
        groups: consentGroups((await readSharingPolicyOf(db)).manifest, q.scope ?? ''),
      }),
    );
  });

  app.post('/authorize', async (c) => {
    const form = await c.req.parseBody({ all: true });
    const params: Record<string, string> = { response_type: 'code' };
    // One `groups` field per checked box.
    const rawGroups = form.groups;
    const checked = (Array.isArray(rawGroups) ? rawGroups : [rawGroups]).filter(
      (g): g is string => typeof g === 'string',
    );
    for (const k of [
      'client_id',
      'redirect_uri',
      'state',
      'code_challenge',
      'code_challenge_method',
      'scope',
      'password',
    ]) {
      const val = form[k];
      if (typeof val === 'string') params[k] = val;
    }

    const v = validateAuthorizeParams(params, store);
    if (v.kind === 'fatal') return c.text(`authorization error: ${v.message}`, 400);
    if (v.kind === 'redirect') {
      return c.redirect(
        appendParams(v.redirectUri, {
          error: v.error,
          error_description: v.message,
          state: params.state ?? '',
        }),
        302,
      );
    }

    // Read now, not when the page was rendered: only groups shared at this moment count.
    const { manifest } = await readSharingPolicyOf(db);
    const rerender = (error: string, keepChecks: boolean) =>
      renderConsent({
        clientId: v.client.clientId,
        clientName: v.client.clientName,
        redirectUri: params.redirect_uri!,
        state: params.state ?? '',
        codeChallenge: params.code_challenge!,
        codeChallengeMethod: 'S256',
        scope: params.scope ?? '',
        error,
        groups: consentGroups(manifest, params.scope ?? '').map((g) => ({
          ...g,
          checked: g.shared && keepChecks && checked.includes(g.id),
        })),
      });

    const password = params.password ?? '';
    const a = Buffer.from(password);
    const b = Buffer.from(env.readSecret);
    const ok = a.length === b.length && timingSafeEqual(a, b);
    if (!ok) return c.html(rerender('Invalid read secret.', true), 401);

    const scopes = approvedScopes(manifest, checked);
    if (!scopes) return c.html(rerender('Check at least one group.', false), 400);

    // The code carries only what the owner checked, never the client's requested `scope`.
    const code = store.issueCode({
      clientId: v.client.clientId,
      redirectUri: params.redirect_uri!,
      codeChallenge: params.code_challenge!,
      codeChallengeMethod: 'S256',
      scopes,
    });
    return c.redirect(appendParams(params.redirect_uri!, { code, state: params.state ?? '' }), 302);
  });

  // --- Token endpoint (both grants) ----------------------------------------

  app.post('/oauth/token', async (c) => {
    addCorsHeaders(c);
    let params: URLSearchParams;
    const ct = c.req.header('content-type') ?? '';
    try {
      if (ct.includes('application/x-www-form-urlencoded')) {
        params = new URLSearchParams(await c.req.text());
      } else if (ct.includes('application/json')) {
        const body = (await c.req.json()) as Record<string, unknown>;
        params = new URLSearchParams();
        for (const [k, val] of Object.entries(body)) {
          if (typeof val === 'string') params.set(k, val);
        }
      } else {
        return c.json(
          { error: 'invalid_request', error_description: 'unsupported content-type' },
          400,
        );
      }
    } catch {
      return c.json({ error: 'invalid_request', error_description: 'malformed body' }, 400);
    }

    const grantType = params.get('grant_type') ?? '';

    // RFC 6749 §2.3.1: client credentials may also be supplied via HTTP Basic.
    // Parse once up front so every grant branch can see the client_id.
    let basicClientId = '';
    let basicClientSecret = '';
    const basic = c.req.header('authorization');
    if (basic?.toLowerCase().startsWith('basic ')) {
      const decoded = Buffer.from(basic.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep > 0) {
        basicClientId = decoded.slice(0, sep);
        basicClientSecret = decoded.slice(sep + 1);
      }
    }

    if (grantType === 'authorization_code') {
      const result = grantAuthorizationCode(
        {
          grantType,
          code: params.get('code') ?? '',
          redirectUri: params.get('redirect_uri') ?? '',
          clientId: params.get('client_id') ?? '',
          codeVerifier: params.get('code_verifier') ?? '',
        },
        mcp,
        store,
      );
      if (!result.ok) {
        return c.json(
          {
            error: result.error,
            ...(result.description ? { error_description: result.description } : {}),
          },
          result.status as 400 | 401,
        );
      }
      return c.json({
        access_token: result.token.accessToken,
        token_type: 'Bearer',
        expires_in: result.token.expiresIn,
        scope: result.token.scope,
        ...(result.token.refreshToken ? { refresh_token: result.token.refreshToken } : {}),
      });
    }

    if (grantType === 'refresh_token') {
      const result = grantRefreshToken(
        {
          grantType,
          refreshToken: params.get('refresh_token') ?? '',
          clientId: params.get('client_id') || basicClientId,
        },
        mcp,
      );
      if (!result.ok) {
        return c.json(
          {
            error: result.error,
            ...(result.description ? { error_description: result.description } : {}),
          },
          result.status as 400 | 401,
        );
      }
      return c.json({
        access_token: result.token.accessToken,
        token_type: 'Bearer',
        expires_in: result.token.expiresIn,
        scope: result.token.scope,
        ...(result.token.refreshToken ? { refresh_token: result.token.refreshToken } : {}),
      });
    }

    const clientId = params.get('client_id') || basicClientId;
    const clientSecret = params.get('client_secret') || basicClientSecret;

    const result = grantClientCredentials(
      { clientId, clientSecret, grantType },
      mcp,
      env.readSecret,
    );
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.description ? { error_description: result.description } : {}),
        },
        result.status as 400 | 401,
      );
    }
    return c.json({
      access_token: result.token.accessToken,
      token_type: 'Bearer',
      expires_in: result.token.expiresIn,
      scope: result.token.scope,
    });
  });

  // --- MCP endpoint (JSON-RPC over POST). Requires Bearer token. -----------
  //
  // We also answer GET / DELETE / OPTIONS so that MCP clients probing the
  // Streamable HTTP transport (claude.ai, Claude Desktop) get a proper
  // 401 / 405 / 204 response instead of a generic 404. A 404 on the resource
  // URL is interpreted as "server unreachable" by claude.ai.

  function buildWwwAuthenticate(req: RequestLike, reason?: string): string {
    const issuer = issuerFrom(req, env.publicUrl);
    const errPart = reason ? ', error="invalid_token"' : '';
    return `Bearer realm="MCP"${errPart}, resource_metadata="${issuer}/.well-known/oauth-protected-resource"`;
  }

  app.options('/', (c) => {
    addCorsHeaders(c);
    return c.body(null, 204);
  });

  app.get('/', (c) => {
    addCorsHeaders(c);
    const auth = c.req.header('authorization') ?? '';
    if (!auth.toLowerCase().startsWith('bearer ')) {
      c.header('WWW-Authenticate', buildWwwAuthenticate(c.req));
      return c.json({ error: 'unauthorized' }, 401);
    }
    const v = verifyToken(auth.slice(7).trim(), mcp);
    if (!v.ok) {
      c.header('WWW-Authenticate', buildWwwAuthenticate(c.req, v.reason));
      return c.json({ error: 'unauthorized', reason: v.reason }, 401);
    }
    // Authenticated but we don't expose a server-to-client SSE stream — the
    // MCP spec allows the server to refuse GET with 405.
    c.header('Allow', 'POST, OPTIONS');
    return c.body(null, 405);
  });

  app.delete('/', (c) => {
    // No session state to terminate. Acknowledge so clients that send DELETE
    // on disconnect don't surface an error.
    addCorsHeaders(c);
    return c.body(null, 204);
  });

  app.post('/', async (c) => {
    addCorsHeaders(c);
    const auth = c.req.header('authorization') ?? '';
    if (!auth.toLowerCase().startsWith('bearer ')) {
      c.header('WWW-Authenticate', buildWwwAuthenticate(c.req));
      return c.json({ error: 'unauthorized' }, 401);
    }
    const token = auth.slice(7).trim();
    const v = verifyToken(token, mcp);
    if (!v.ok) {
      c.header('WWW-Authenticate', buildWwwAuthenticate(c.req, v.reason));
      return c.json({ error: 'unauthorized', reason: v.reason }, 401);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } },
        400,
      );
    }
    const server = await mcpServerFor(db, preferences, v.scopes);
    const response = await server.handle(body);
    return c.json(response);
  });

  // --- Root-level discovery aliases ----------------------------------------

  const discovery = new Hono();

  discovery.options('*', (c) => {
    addCorsHeaders(c);
    return c.body(null, 204);
  });

  discovery.get('/.well-known/oauth-authorization-server', (c) => {
    addCorsHeaders(c);
    return c.json(authMetadata(issuerFrom(c.req, env.publicUrl), mcp.refreshEnabled));
  });
  discovery.get('/.well-known/oauth-protected-resource', (c) => {
    addCorsHeaders(c);
    return c.json(resourceMetadata(issuerFrom(c.req, env.publicUrl)));
  });
  // Per draft RFC 9728: the resource server may publish PRM at a path
  // matching the resource URL, e.g. /.well-known/oauth-protected-resource/mcp.
  discovery.get('/.well-known/oauth-protected-resource/mcp', (c) => {
    addCorsHeaders(c);
    return c.json(resourceMetadata(issuerFrom(c.req, env.publicUrl)));
  });

  return { mcp: app, discovery };
}

/**
 * Permissive CORS for MCP + OAuth endpoints. claude.ai and other browser-side
 * MCP clients require these headers to read responses.
 */
interface CorsCtx {
  header(name: string, value: string): void;
  req: { header(name: string): string | undefined };
}

function addCorsHeaders(c: CorsCtx): void {
  const origin = c.req.header('origin') ?? '*';
  c.header('Access-Control-Allow-Origin', origin);
  c.header('Access-Control-Allow-Credentials', 'true');
  c.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  c.header(
    'Access-Control-Allow-Headers',
    'authorization, content-type, mcp-session-id, mcp-protocol-version',
  );
  c.header(
    'Access-Control-Expose-Headers',
    'www-authenticate, mcp-session-id, mcp-protocol-version',
  );
  c.header('Access-Control-Max-Age', '86400');
}

// --- helpers ---------------------------------------------------------------

type AuthorizeValidation =
  | { kind: 'ok'; client: RegisteredClient }
  | { kind: 'redirect'; redirectUri: string; error: string; message: string }
  | { kind: 'fatal'; message: string };

function validateAuthorizeParams(
  q: Record<string, string | undefined>,
  store: AuthStore,
): AuthorizeValidation {
  const clientId = q.client_id;
  const redirectUri = q.redirect_uri;
  if (!clientId) return { kind: 'fatal', message: 'missing client_id' };
  if (!redirectUri) return { kind: 'fatal', message: 'missing redirect_uri' };

  const client = store.getClient(clientId);
  if (!client) return { kind: 'fatal', message: 'unknown client_id' };
  if (!client.redirectUris.includes(redirectUri)) {
    return { kind: 'fatal', message: 'redirect_uri not registered for this client_id' };
  }

  if (q.response_type !== 'code') {
    return {
      kind: 'redirect',
      redirectUri,
      error: 'unsupported_response_type',
      message: 'only response_type=code is supported',
    };
  }
  if (!q.code_challenge) {
    return {
      kind: 'redirect',
      redirectUri,
      error: 'invalid_request',
      message: 'code_challenge is required (PKCE)',
    };
  }
  if (q.code_challenge_method !== 'S256') {
    return {
      kind: 'redirect',
      redirectUri,
      error: 'invalid_request',
      message: 'only code_challenge_method=S256 is supported',
    };
  }
  return { kind: 'ok', client };
}

function appendParams(base: string, extra: Record<string, string>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(extra)) {
    if (v !== '') u.searchParams.set(k, v);
  }
  return u.toString();
}

function isAcceptableRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    const isLoopback =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    return parsed.protocol === 'https:' || isLoopback;
  } catch {
    return false;
  }
}
