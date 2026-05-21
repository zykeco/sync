---
'@zykeco/sync-server': minor
---

feat(mcp): add `PUBLIC_URL` env var for OAuth issuer override

When the server runs behind a TLS-terminating reverse proxy, the request
URL on the Node socket reads `http://internal-host`, so the MCP
discovery doc advertised `http://` endpoints and claude.ai bailed with
"Couldn't reach the MCP server".

Set `PUBLIC_URL` to your public base URL (e.g.
`https://sync.example.com`) and the OAuth issuer + discovery endpoints

- `WWW-Authenticate: resource_metadata=...` pointer all use it.

Precedence:

1. `PUBLIC_URL` (recommended for production)
2. `X-Forwarded-Proto` + `X-Forwarded-Host` from the proxy
3. The raw request URL (works for local dev / tests)

See `apps/sync-server/README.md` for the full MCP setup walkthrough.
