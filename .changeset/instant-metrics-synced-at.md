---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
'@zykeco/sync-server': minor
---

Add the `instant_metrics` collection (manually-entered readings — weight, blood pressure, …) to the sync allowlist, and stamp every accepted record write with a `synced_at` server-received timestamp (new column, migration `0001`). Client `updatedAt` cannot serve as a pull cursor — a delayed push carrying an older `updatedAt` would land behind a cursor another device already advanced past — so `synced_at` lays the groundwork for a future pull/read path while the schema is still cheap to evolve. Rows written before the upgrade carry `synced_at = 0`. Rows skipped by the LWW guard keep their prior `synced_at`.

Also fixes stale doc comments left over from the schemaless-records cutover (`wipe()` scope in the client, `RecordEnvelope.id` type in the protocol).
