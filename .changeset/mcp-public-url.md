---
'@zykeco/sync-server': patch
---

feat(mcp): add `PUBLIC_URL` env var for OAuth issuer override

When the server runs behind a TLS-terminating reverse proxy, the
`X-Forwarded-Proto` fallback only works if the proxy is correctly
configured to send it — fragile in practice. Set `PUBLIC_URL` (e.g.
`https://sync.example.com`) and the OAuth issuer, discovery endpoints,
and `WWW-Authenticate: resource_metadata=…` pointer all derive from it.

Precedence:

1. `PUBLIC_URL` (recommended for production)
2. `X-Forwarded-Proto` + `X-Forwarded-Host` from the proxy
3. The raw request URL (works for local dev / tests)

See `apps/sync-server/README.md` for the full MCP setup walkthrough.
