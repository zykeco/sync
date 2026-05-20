---
'@zykeco/sync-server': patch
---

fix(mcp): honor X-Forwarded-Proto / X-Forwarded-Host in discovery URLs

When the server runs behind a TLS-terminating reverse proxy (the typical
self-host deployment), discovery documents advertised `http://…`
endpoints because Node only sees the proxy's plain-HTTP forward. MCP
clients then tried to fetch `http://…/mcp/authorize` and failed with
"Couldn't reach the MCP server".

The issuer URL is now derived from `X-Forwarded-Proto` and
`X-Forwarded-Host` when present, falling back to the request URL
otherwise. Affects:

- `/.well-known/oauth-authorization-server`
- `/.well-known/oauth-protected-resource`
- `WWW-Authenticate: Bearer resource_metadata=…` on 401 responses
