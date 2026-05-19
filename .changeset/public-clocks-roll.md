---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
---

Align with mobile schema; add hard-delete via `deletions` and return stored/deleted ids.

**Breaking — schema + wire + return shape.**

- All entities now use a client-generated INTEGER `id` as primary key (no autoincrement). `daily_metrics`/`weekly_metrics` keep `(date, metric_key)` as a unique index, `sleep_sessions` keeps the schemaless envelope.
- Drop the `Ms` suffix on every timestamp column and wire field: `createdAtMs` → `createdAt`, `updatedAtMs` → `updatedAt`, `receivedAtMs` → `receivedAt`. Values stay epoch ms.
- Remove soft-delete: drop `deletedAtMs` from `sleep_sessions` entirely. Deletes are now hard.
- New `deletions` on `client.sync()`: `{ dailyMetrics?: number[]; weeklyMetrics?: number[]; sleepSessions?: number[] }`. Runs **before** upserts, in parallel across namespaces. Deleting a missing id is a silent success.
- New server endpoints `POST /v1/sync/{namespace}/delete` with `{ ids: number[] }` → `{ deleted: number[], serverNowMs }`.
- Batch upsert response shape: `{ written: number, serverNowMs }` → `{ stored: number[], serverNowMs }`.
- `PushResult` becomes `{ stored: { … ids[] }; deleted: { … ids[] }; serverNowMs }`.
- `data` is now optional on `client.sync()` (a deletion-only call is valid).
