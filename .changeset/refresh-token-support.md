---
'@zykeco/sync-server': minor
---

Add OAuth refresh token support to the MCP server.

The `authorization_code` grant now also returns a `refresh_token`, and the token endpoint accepts `grant_type=refresh_token` to mint a new access token without re-running the consent flow — so MCP clients (claude.ai, Claude Code) no longer need a fresh login every time the access token expires.

Refresh tokens are stateless (HMAC-signed, with the issuing `client_id` and expiry bound into the signature): they survive server restarts and slide forward on each use, capped by an absolute chain lifetime. Each refresh re-issues a new refresh token. Because the design is stateless, this is sliding re-issuance rather than reuse-detected rotation: a presented refresh token stays valid until its own expiry. The `refresh_token` grant is advertised in the discovery metadata and the DCR registration response.

New env vars: `MCP_REFRESH_ENABLED` (default `true`), `MCP_REFRESH_TTL_SECONDS` (default 30 d), `MCP_REFRESH_MAX_TTL_SECONDS` (default 90 d).

Note: because refresh tokens are stateless, individual tokens cannot be revoked before they expire — rotate `MCP_TOKEN_SECRET` to invalidate all outstanding tokens at once.

Hardening: the new refresh-token TTL env vars are validated at startup (positive integers; `MCP_REFRESH_MAX_TTL_SECONDS >= MCP_REFRESH_TTL_SECONDS`), and `MCP_TOKEN_SECRET` must now be at least 32 characters since it protects long-lived refresh tokens. Deployments with a shorter secret will fail fast on startup — set a longer one (e.g. `openssl rand -hex 32`).
