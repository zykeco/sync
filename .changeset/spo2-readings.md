---
'@zykeco/sync-protocol': minor
'@zykeco/data-api': minor
'@zykeco/sync-server': minor
---

Single SpO₂ readings.

- `@zykeco/sync-protocol`: the collection `spo2_readings` (one record per reading of a Zyke Band: `measuredAtUtc`, `value`, `source` `automatic` or `on_demand`, `deviceId`) and the daily metric keys `spo2_day_avg`, `spo2_day_min` and `spo2_day_max`, all in the sharing group `body`.
- `@zykeco/data-api`: `GET /v1/data/spo2-readings` (`from`, `to`, `deviceId`, `source`) and the MCP read `listSpo2Readings`. `DATA_API_INDEXES` has a new index for the collection: a server that runs the list once has to run it again.
- `@zykeco/sync-server`: the MCP tool `list_spo2_readings`. Servers without this version answer 404 for the collection, and the app sends the readings once the server is updated.

Keys and connections with `body` (`data:read:body`) read the single readings too.
