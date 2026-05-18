---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
---

Schemaless server storage for `sleep_sessions`.

**Breaking — wire shape change.** `SleepSessionWrite` is now an envelope: `{ id, isoDate, updatedAtMs, payloadVersion, payload, deletedAtMs? }`. All domain fields (`type`, `sleepOnsetS`, `cycles`, scoring, …) move into `payload`, which the server stores opaquely. The mobile app can now evolve sleep-session fields without a server release.

- Server table collapses to metadata + JSON payload.
- Adds soft-delete via `deletedAtMs` (tombstones propagate through delta-sync).
- Adds LWW guard on upsert — older `updatedAtMs` writes do not overwrite newer rows.
- `GET /v1/sync/sleep-sessions/range` drops the `?type=` query param (filter inside payload client-side).
- New `makeSleepSessionWrite()` helper plus `SleepSessionPayloadV1` schema in `@zykeco/sync-protocol` for typed client-side construction.
