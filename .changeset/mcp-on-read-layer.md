---
'@zykeco/data-api': minor
'@zykeco/sync-server': minor
---

The MCP tools now read through the read layer of `@zykeco/data-api`. New exports: `createMcpReader(client, options)`, the reads behind every MCP tool in the shapes the tools answer with (one read transaction per call with the profile and the timezone history), each answered as an `McpRead` that carries the preferences the read saw, and `isMcpRead`; `readInContext`, which reads with that context but needs no change feed in the store; `loadUserPreferences`; `withCanonicalMetricKey`, `METRIC_KEY_COLLECTIONS` and `TIMEZONES_STATEMENT`. The self-hosted server's MCP tools keep their names, schemas, descriptions and answers, with one change: while the user hides the Ready Score, its rows are filtered in SQL before the limit, so a page is filled from the rows behind them instead of coming back short; and a timezone row without a numeric `effectiveFrom` is left out of the history instead of decorating instants before the first valid row.
