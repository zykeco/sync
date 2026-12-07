---
'@zykeco/data-api': minor
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
'@zykeco/sync-server': minor
---

New package `@zykeco/data-api`: the REST data API both Zyke sync servers mount. It holds the read layer over the `records` table (typed resources, raw records, the change feed, timezone decoration, Load metric key aliases, score hiding in SQL), `createDataRoutes()` for `/v1/data/*`, `/v1/whoami` and `/v1/openapi.json`, the OpenAPI document generated from TypeBox schemas, and a framework-neutral conformance suite (`@zykeco/data-api/conformance`).

`@zykeco/sync-protocol`: a hidden Ready Score now also withholds its baselines (`ready_score_7d`, `_30d`, `_90d`) and calculation marker; `isReadyScoreMetricKey()` is the shared rule. This fixes the MCP tools, which returned the baselines of a hidden score.
