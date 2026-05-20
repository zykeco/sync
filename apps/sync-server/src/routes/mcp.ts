import { Hono } from 'hono';

import type { Env, McpEnv } from '../env.js';
import { grantClientCredentials, verifyToken } from '../mcp/oauth.js';
import { createMcpServer, type McpServer } from '../mcp/server.js';
import { buildTools } from '../mcp/tools.js';
import { createTimezoneResolver } from '../mcp/timezones.js';
import type { Db } from '../db/client.js';

export interface McpDeps {
  db: Db;
  env: Env;
  mcp: McpEnv;
}

export function mcpRoutes(deps: McpDeps): Hono {
  const { db, env, mcp } = deps;
  const tz = createTimezoneResolver(db);
  const server: McpServer = createMcpServer(buildTools(db, tz));

  const app = new Hono();

  // OAuth: client_credentials grant.
  app.post('/oauth/token', async (c) => {
    let params: URLSearchParams;
    const ct = c.req.header('content-type') ?? '';
    try {
      if (ct.includes('application/x-www-form-urlencoded')) {
        params = new URLSearchParams(await c.req.text());
      } else if (ct.includes('application/json')) {
        const body = (await c.req.json()) as Record<string, unknown>;
        params = new URLSearchParams();
        for (const [k, v] of Object.entries(body)) {
          if (typeof v === 'string') params.set(k, v);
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

    // RFC 6749 §2.3.1: client credentials may also be supplied via Basic auth.
    let clientId = params.get('client_id') ?? '';
    let clientSecret = params.get('client_secret') ?? '';
    const basic = c.req.header('authorization');
    if (basic?.toLowerCase().startsWith('basic ')) {
      const decoded = Buffer.from(basic.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep > 0) {
        if (!clientId) clientId = decoded.slice(0, sep);
        if (!clientSecret) clientSecret = decoded.slice(sep + 1);
      }
    }

    const result = grantClientCredentials(
      { clientId, clientSecret, grantType: params.get('grant_type') ?? '' },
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
    });
  });

  // OAuth metadata discovery (RFC 8414).
  app.get('/oauth/.well-known/oauth-authorization-server', (c) => {
    const base = new URL(c.req.url);
    const issuer = `${base.protocol}//${base.host}`;
    return c.json({
      issuer,
      token_endpoint: `${issuer}/mcp/oauth/token`,
      grant_types_supported: ['client_credentials'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      response_types_supported: [],
    });
  });

  // MCP endpoint (JSON-RPC over POST). Requires Bearer token.
  app.post('/', async (c) => {
    const auth = c.req.header('authorization') ?? '';
    if (!auth.toLowerCase().startsWith('bearer ')) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const token = auth.slice(7).trim();
    const v = verifyToken(token, mcp);
    if (!v.ok) {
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
    const response = await server.handle(body);
    return c.json(response);
  });

  return app;
}
