---
'@zykeco/sync-server': minor
---

Add MCP (Model Context Protocol) integration to the sync server. New `/mcp` endpoint exposes read-only tools over JSON-RPC for the eight synced namespaces, with timezone-aware and human-readable transforms applied at read time:

- `heart_rate_minute` rows gain `minuteStartTz`
- `daily_stress_burden` rows gain `peakScoreTz`
- `sleep_sessions` payloads gain `sleepOnsetTz`, `wakeTimeTz`, cycle `startTz` / `endTz`, plus `wasoR`, `restorativeSleepR`, `sleepDeficitR` as `hh:mm:ss`
- `daily_metrics` / `weekly_metrics` rows gain a `valueType` annotation inferred from the metric key (e.g. `sleep_optimum_s` → `seconds`)

Authentication uses OAuth 2.0 `client_credentials` (`POST /mcp/oauth/token`): the configured `MCP_CLIENT_ID` plus the existing `READ_SECRET` mint a short-lived bearer token, signed with `MCP_TOKEN_SECRET` (HMAC-SHA256, opaque, stateless). New env vars: `MCP_CLIENT_ID`, `MCP_TOKEN_SECRET`, `MCP_TOKEN_TTL_SECONDS` (default 3600), `MCP_ENABLED` (default `true`).
