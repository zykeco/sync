---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
'@zykeco/sync-server': minor
---

Add the `log_entries` collection — Daily Log entries, the things a user logged for a given day (medication, supplements, illness, a late meal, …) — to the sync allowlist. As with `instant_metrics`, that is the whole server-side change: no table, no route and no migration, because the schemaless `records` store accepts a collection the moment its name is known.

**Self-hosters must upgrade before installing the mobile release that syncs the Daily Log.** An older server answers 404 `unknown collection` for `log_entries`, and the client treats any per-collection failure as a failed flush, so sync stalls for that user. Nothing is lost: no cursor advances, and the next write retries the whole flush, which succeeds once the server is upgraded.

`@zykeco/sync-protocol` gains the read-side helpers both the self-hosted and the hosted MCP server narrow the Log with: `LogEntryPayload`/`readLogEntry` for an entry, `readLogDefinitions` for the configuration — which is not a collection of its own but two JSON strings, `customLogDefinitions` and `favoriteLogDefinitions`, that the app projects onto `user_profile` — plus `resolveLogDefinitionLabel` and `isUserLogDefinitionId`. `UserProfilePayload` documents the two new optional fields. As with `UserProfilePayload`, none of it is a request validator: every collection still shares one route and one open `payload` schema, so a newer client can add a field without 400-ing against an older server.

The MCP server gains `list_log_entries` (day-range and definition filters, rows decorated with `recordedAtTz` and — for the definitions the user authored or renamed — `definitionLabel`), and `query_collection` accepts `log_entries`.
