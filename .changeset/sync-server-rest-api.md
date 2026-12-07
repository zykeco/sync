---
'@zykeco/sync-server': minor
---

Mount the shared REST data API (`@zykeco/data-api`): `/v1/whoami`, `/v1/openapi.json` and every `/v1/data/*` endpoint, the same API Zyke Cloud serves, without webhooks. `READ_SECRET` grants `data:read`, `WRITE_SECRET` every scope, and the new `API_KEYS` variable (`name:secret` pairs, secrets of at least 32 characters) adds read-only keys. `REST_API_ENABLED=false` leaves the paths unmounted. Migrations now also create the data API's read indexes, and the server prunes change feed tombstones older than 90 days at start and daily. `zyke-sync-startup` keeps every `.env` line it does not own (such as `API_KEYS` and `MCP_*`) instead of rewriting the file with only its four keys.
