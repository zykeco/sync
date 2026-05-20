---
'@zykeco/sync-server': patch
---

fix(mcp): handle GET / OPTIONS / DELETE on /mcp + add CORS

Claude.ai's MCP connector probes the resource URL with GET (per the
Streamable HTTP transport spec) and OPTIONS (CORS preflight) before
issuing a POST. The server was returning 404 for both, which claude.ai
surfaces as "Couldn't reach the MCP server".

- `GET /mcp` without auth → 401 with `WWW-Authenticate`
- `GET /mcp` with valid auth → 405 + `Allow: POST, OPTIONS` (no SSE stream)
- `OPTIONS /mcp` and `OPTIONS /.well-known/*` → 204 with CORS headers
- `DELETE /mcp` → 204 (no session state to terminate)
- Permissive CORS on `/mcp`, discovery, `/register`, `/oauth/token`
