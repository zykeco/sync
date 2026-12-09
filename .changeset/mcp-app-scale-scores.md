---
'@zykeco/sync-protocol': minor
'@zykeco/data-api': minor
'@zykeco/sync-server': minor
---

The MCP tools give scores on the scale the app shows. Ready, Load and the Load parts (daily metrics, any spelling, baselines included), the sleep-session `sleepScore` and the activity `loadScore`, `cardioLoad` and `movementLoad` are stored at ten times the app value; `createMcpReader` now divides them, so AI clients read 7.1 instead of 71. The daily `sleep_score` and every other value stay as stored. REST, webhooks and `query_collection` keep the stored values. `SCORE_SCALE_NOTE` now says the typed tools' scores are on the app scale (it no longer asks clients to divide), and the new `STORED_SCORE_NOTE` tells clients that `query_collection` is unconverted.
