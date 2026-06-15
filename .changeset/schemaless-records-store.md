---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
'@zykeco/sync-server': minor
---

Make sync storage schemaless. All per-entity tables, stores, routes, and TypeBox schemas are collapsed into a single generic `records` table and one `RecordEnvelope` (`collection`, `id`, `updatedAt`, `payloadVersion`, `payload`, optional `attachment`). A mobile schema change no longer requires a matching server change — domain fields live in the opaque JSON `payload`.

**Breaking.** The wire protocol, HTTP endpoints, client `SyncData`/`SyncDeletions`/`PushResult` shapes, and the DB schema all change. Sync is now `POST /v1/sync/{collection}/(batch|delete)`; the activity heart-rate stream moves into an `attachment` column and the `activityHeartRate` namespace is removed. Cutover is drop-the-DB-and-resync (no data migration) — see `apps/sync-server/docs/mobile-migration.md`.
