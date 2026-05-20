---
'@zykeco/sync-server': minor
---

feat(mcp): add OAuth 2.1 authorization_code + PKCE flow

Adds full support for connecting interactive MCP clients (Claude.ai web,
Claude Desktop "Custom Connectors") to the sync server's MCP endpoint:

- Dynamic Client Registration (RFC 7591) at `POST /mcp/register`
- Authorization endpoint with consent screen at `GET/POST /mcp/authorize`
- PKCE S256 verification on `/mcp/oauth/token` with `grant_type=authorization_code`
- Discovery metadata at root-level `.well-known` paths (RFC 8414 + RFC 9728)
- `WWW-Authenticate: Bearer ... resource_metadata=...` header on 401 responses
- `GET /mcp` (401 / 405) and `OPTIONS /mcp` (CORS preflight) so MCP clients
  probing the Streamable HTTP transport see a real response instead of 404
- Permissive CORS on `/mcp`, `/.well-known/*`, and all OAuth endpoints

The existing `client_credentials` grant continues to work for headless
agents. Client registrations are kept in-memory; restart the server and
re-add the connector if needed.
