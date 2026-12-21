---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/data-api': minor
'@zykeco/sync-server': minor
---

Data sharing and group scopes.

- `@zykeco/sync-protocol`: sharing groups (`basics`, `scores`, `heart`, `heart_rate_minute`, `sleep`, `stress`, `activity`, `body`, `logs`, `assessment`), the sharing manifest and policy wire types, and the sharing rules that map every collection, metric key and embedded field to a group (`groupOfRecord`, `applySharing`, `sharingRulesJson`).
- `@zykeco/server-core`: `sharingRowCondition` (the rules as a SQL condition over `records`), `enforceSharing` (deletes withheld records and nulls withheld embedded fields in place, in one write transaction, idempotent) and `filterBatchForSharing` (write-time filtering of a sync batch).
- `@zykeco/data-api`: group scopes (`data:read:<group>`; `data:read` keeps meaning everything). Every read path applies the user's manifest intersected with the caller's scopes, rows in SQL and fields through `applySharing`: typed resources of a withheld group answer `403 not_shared` or `403 insufficient_scope`, mixed answers carry `meta.withheld`, `/v1/whoami` and `/v1/data/collections` add `sharing`, and cursors expire when the access changes. `createDataRoutes` takes `sharingOf`, `createMcpReader` takes `access` (and `manifest`), with `MCP_TOOL_GROUPS`, `mcpToolVisible`, `mcpQueryCollections` and `renderSharingInstructions` for the MCP servers. The conformance harness gains `setSharing` (required) and `mcp` (optional). Webhook endpoints carry the groups their bodies may hold, bodies are built under them, and a sharing change purges the webhook copies and queues `data.resync_required` with reason `sharing_changed`.
- `@zykeco/sync-server`: `GET`/`PUT /v1/sync/sharing` (policy in `store_meta`, enforced on the whole store in one write transaction, 409/423/429), write-time filtering with `filtered` in the batch answer, `API_KEYS` entries `name:secret:group|group`, MCP consent with groups and scopes signed into the tokens (filtered `tools/list`, `query_collection` and instructions), and `features: ['sharing', 'scoped_keys']` on `GET /v1/health`.
