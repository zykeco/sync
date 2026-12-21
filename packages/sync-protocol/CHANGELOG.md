# @zykeco/sync-protocol

## 0.24.0

### Minor Changes

- [#62](https://github.com/zykeco/sync/pull/62) [`d0136d4`](https://github.com/zykeco/sync/commit/d0136d439f5aa2c16308674bc85f7aacfd9d88a0) Thanks [@ps73](https://github.com/ps73)! - Single SpO₂ readings.
  - `@zykeco/sync-protocol`: the collection `spo2_readings` (one record per reading of a Zyke Band: `measuredAtUtc`, `value`, `source` `automatic` or `on_demand`, `deviceId`) and the daily metric keys `spo2_day_avg`, `spo2_day_min` and `spo2_day_max`, all in the sharing group `body`. `SPO2_READING_SOURCES` lists the sources.
  - `@zykeco/data-api`: `GET /v1/data/spo2-readings` (`from`, `to`, `deviceId`, `source`) and the MCP read `listSpo2Readings`. `DATA_API_INDEXES` has a new index for the collection: a server that runs the list once has to run it again. `inferValueType` reads the SpO₂ daily metrics as `percent`.
  - `@zykeco/sync-server`: the MCP tool `list_spo2_readings`. Servers without this version answer 404 for the collection, and the app sends the readings once the server is updated.

  Keys and connections with `body` (`data:read:body`) read the single readings too.

## 0.23.0

### Minor Changes

- [#60](https://github.com/zykeco/sync/pull/60) [`1a7f3a7`](https://github.com/zykeco/sync/commit/1a7f3a7d75412dd2abf3568ed68bc0ec8fe23e3a) Thanks [@ps73](https://github.com/ps73)! - Data sharing and group scopes.
  - `@zykeco/sync-protocol`: sharing groups (`basics`, `scores`, `heart`, `heart_rate_minute`, `sleep`, `stress`, `activity`, `body`, `logs`, `assessment`), the sharing manifest and policy wire types, and the sharing rules that map every collection, metric key and embedded field to a group (`groupOfRecord`, `applySharing`, `sharingRulesJson`).
  - `@zykeco/server-core`: `sharingRowCondition` (the rules as a SQL condition over `records`), `enforceSharing` (deletes withheld records and nulls withheld embedded fields in place, in one write transaction, idempotent) and `filterBatchForSharing` (write-time filtering of a sync batch). Change feed version 2 (`CHANGE_FEED_SCHEMA_VERSION` 2): a tombstone keeps the deleted row's metric key (`record_tombstones.metric_key`, written by the delete trigger), so a deletion is withheld from a reader like its record (`SharingColumns.metricKey`). `CHANGE_FEED_MIGRATION` includes it; a store of version 1 upgrades in place with `CHANGE_FEED_UPGRADE_V2` (a Drizzle-managed server declares the column, `CHANGE_FEED_V2_TABLES`, and appends `CHANGE_FEED_V2_INSTALL`) before any change feed read or webhook dispatch: the data API's change feed and dispatcher read the column.
  - `@zykeco/data-api`: group scopes (`data:read:<group>`; `data:read` keeps meaning everything). Every read path applies the user's manifest intersected with the caller's scopes, rows in SQL and fields through `applySharing`: typed resources of a withheld group answer `403 not_shared` or `403 insufficient_scope`, mixed answers carry `meta.withheld`, `/v1/whoami` and `/v1/data/collections` add `sharing`, and cursors expire when the access changes. `createDataRoutes` takes `sharingOf`, `createMcpReader` takes `access` (and `manifest`), with `MCP_TOOL_GROUPS`, `mcpToolVisible`, `mcpQueryCollections` and `renderSharingInstructions` for the MCP servers. The conformance harness gains `setSharing` (required) and `mcp` (optional). Webhook endpoints carry the groups their bodies may hold, bodies are built under them, and a sharing change purges the webhook copies and queues `data.resync_required` with reason `sharing_changed`. A delivery stores the groups its body may contain, or `groups: null` when a row in it names no group: such a body is shown and retried only with `data:read`, sent only while the user shares everything, and purged by a narrowing to any `custom` manifest (a store reads its delivery rows from before `groups` as `null` for `records.changed`). Retrying any `records.changed` delivery, ids only included, needs data scopes covering its groups, checked in the send gate. The change feed withholds a deletion from a scoped reader by the metric key its tombstone kept, and the webhook dispatcher classifies deletions the same way, and upserts by their effective metric key even for an endpoint without records.
  - `@zykeco/sync-server`: `GET`/`PUT /v1/sync/sharing` (policy in `store_meta`, enforced on the whole store in one write transaction, 409/423/429), write-time filtering with `filtered` in the batch answer, `API_KEYS` entries `name:secret:group|group`, MCP consent with groups and scopes signed into the tokens (filtered `tools/list`, `query_collection` and instructions), and `features: ['sharing', 'scoped_keys']` on `GET /v1/health`. Migration `0004_tombstone-metric-key` upgrades the change feed to version 2 in place (tombstones keep the deleted row's metric key).

## 0.22.0

### Minor Changes

- [#58](https://github.com/zykeco/sync/pull/58) [`f063a09`](https://github.com/zykeco/sync/commit/f063a09eaae43625c5765e5be3b3fc5cdc8b9f3f) Thanks [@ps73](https://github.com/ps73)! - The MCP tools give scores on the scale the app shows. Ready, Load and the Load parts (daily metrics, any spelling, baselines included), the sleep-session `sleepScore` and the activity `loadScore`, `cardioLoad` and `movementLoad` are stored at ten times the app value; `createMcpReader` now divides them, so AI clients read 7.1 instead of 71. The daily `sleep_score` and every other value stay as stored. REST, webhooks and `query_collection` keep the stored values. `SCORE_SCALE_NOTE` now says the typed tools' scores are on the app scale (it no longer asks clients to divide), and the new `STORED_SCORE_NOTE` tells clients that `query_collection` is unconverted.

## 0.21.1

### Patch Changes

- [#56](https://github.com/zykeco/sync/pull/56) [`d6763d0`](https://github.com/zykeco/sync/commit/d6763d02281672b8a4a95b416e153e6d2af11415) Thanks [@ps73](https://github.com/ps73)! - Tell AI clients how a stored score maps to the app. Ready, Sleep and Load, and the Load parts, are stored at ten times the value the app shows (71 is shown as 7.1), so clients quoted them as integers out of 100. The new `SCORE_SCALE_NOTE` says to divide by 10 and give one decimal; the `numbers` guidance, the score-carrying tool descriptions of the self-hosted server and the REST schema descriptions carry it. The `wording` and `hide` modes now say "never the numeric value".

## 0.21.0

### Minor Changes

- [#54](https://github.com/zykeco/sync/pull/54) [`187bb1b`](https://github.com/zykeco/sync/commit/187bb1bc5575e287797f9fbf8ebd73c59bc1d6ac) Thanks [@ps73](https://github.com/ps73)! - The weekly Assessment syncs and reads. Two new collections: `assessment_snapshots` (one row per Monday, id = `weekStartIsoDate`, with the score from -5.0 to +5.0, the scores of the last 4 weeks and the weeks before them, band, trend and the calibration flag) and `assessment_metrics` (one row per metric and Monday, id = `<metricKey>:<weekStartIsoDate>`, with the `computedAtUtc` of its snapshot, raw values, ratings, coverage, method, confidence, weight and the reference anchors in force that week). `@zykeco/sync-protocol` adds the open payload schemas, the read-side narrowing `readAssessmentSnapshot` and `readAssessmentMetric`, `assessmentMetricRecordId`, `parseAssessmentAnchors`, `metricBelongsToSnapshot` (a metric row belongs to a snapshot only when both carry the same `computedAtUtc`, since the two collections sync separately), the band, trend, domain and direction vocabularies, `joinOr` (a vocabulary as "a, b or c"), and an Assessment line in the score guidance of `renderPreferenceInstructions` (hiding the Ready Score never hides it). `@zykeco/data-api` adds the REST resources `/v1/data/assessments` and `/v1/data/assessment-metrics` (ranges on `weekStartIsoDate`, a `metric` filter on the metrics) and `createMcpReader().listAssessments`; both answer `anchors` as an object or null (JSON text of an object is parsed, malformed text, scalars and arrays read as null). The self-hosted server adds the MCP tool `list_assessments`: snapshots newest first, each with the metric rows of the same computation (equal `computedAtUtc`) nested unless `includeMetrics` is false, filtered by `from`/`to` (inclusive) and to some metrics with `metric`, the metrics' `anchors` and `source` only with `includeReferences`, 26 weeks by default and at most 52 with the metrics nested (200 without). Its description states, whatever the synced preferences, that the Assessment is not a biological age, a health status or a risk.

## 0.20.0

## 0.19.0

## 0.18.0

## 0.17.0

### Minor Changes

- [#43](https://github.com/zykeco/sync/pull/43) [`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3) Thanks [@ps73](https://github.com/ps73)! - New package `@zykeco/data-api`: the REST data API both Zyke sync servers mount. It holds the read layer over the `records` table (typed resources, raw records, the change feed, timezone decoration, Load metric key aliases, score hiding in SQL), `createDataRoutes()` for `/v1/data/*`, `/v1/whoami` and `/v1/openapi.json`, the OpenAPI document generated from TypeBox schemas, and a framework-neutral conformance suite (`@zykeco/data-api/conformance`).

  `@zykeco/sync-protocol`: a hidden Ready Score now also withholds its baselines (`ready_score_7d`, `_30d`, `_90d`) and calculation marker; `isReadyScoreMetricKey()` is the shared rule. This fixes the MCP tools, which returned the baselines of a hidden score.

## 0.16.0

### Minor Changes

- [#40](https://github.com/zykeco/sync/pull/40) [`4292107`](https://github.com/zykeco/sync/commit/429210731749f55fd15ca3cc3eb2ce446a1b2881) Thanks [@ps73](https://github.com/ps73)! - Share the collection list and add a change feed to the records store.
  - `@zykeco/sync-protocol` exports `COLLECTIONS`, `Collection` and `isCollection`, now with all 14
    collections the apps push. The self-hosted server imports them, so it accepts `log_types`,
    `body_state_events` and `vo2max_calibrations` like the hosted backend.
  - `@zykeco/server-core` exports the change feed DDL (`CHANGE_FEED_MIGRATION`, the wipe and prune
    statements): a per-store sequence stamped by triggers on every row a write really changed, plus
    tombstones for deleted rows and an epoch that a wipe renews. It is the base for the REST change
    feed and webhooks.
  - `@zykeco/sync-server` migrates its store to the change feed (migration `0003`, existing rows are
    numbered in the order they arrived) and wipes without leaving tombstones.

## 0.15.0

### Minor Changes

- [#38](https://github.com/zykeco/sync/pull/38) [`a3ef559`](https://github.com/zykeco/sync/commit/a3ef55913ea4b33748ad5aedd293c2fc388acfee) Thanks [@ps73](https://github.com/ps73)! - Record ids can be strings. `RecordId` is now a non-negative integer or a string of 1–128 characters
  (a UUID or a natural key), so clients without integer primary keys can sync. Ids keep their type: an
  integer comes back as an integer and a string as a string, and `5` and `"5"` are different ids, so
  existing integer-id clients see no change.
  - `sync-protocol`: `RecordId` (and `RECORD_ID_MAX_LENGTH`) cover both forms in record envelopes,
    deletions and acks.
  - `server-core` / `sync-client`: id arrays are typed `RecordId[]` instead of `number[]`.
  - `sync-server`: the `records.id` column is declared `blob` (no type affinity) and migration 0002
    rebuilds the table, keeping existing integer ids and both read indexes. The MCP tools accept
    string ids: `get_activity` takes an integer or a string id, and `list_heart_rate_minute` filters
    by an integer or a string `deviceId`.

## 0.14.0

### Minor Changes

- [#36](https://github.com/zykeco/sync/pull/36) [`b1d2a7f`](https://github.com/zykeco/sync/commit/b1d2a7f710a7ea0acd32b239725992d3744017c8) Thanks [@ps73](https://github.com/ps73)! - Add the `log_entries` collection — Daily Log entries, the things a user logged for a given day (medication, supplements, illness, a late meal, …) — to the sync allowlist. As with `instant_metrics`, that is the whole server-side change: no table, no route and no migration, because the schemaless `records` store accepts a collection the moment its name is known.

  **Self-hosters must upgrade before installing the mobile release that syncs the Daily Log.** An older server answers 404 `unknown collection` for `log_entries`, and the client treats any per-collection failure as a failed flush, so sync stalls for that user. Nothing is lost: no cursor advances, and the next write retries the whole flush, which succeeds once the server is upgraded.

  `@zykeco/sync-protocol` gains the read-side helpers both the self-hosted and the hosted MCP server narrow the Log with: `LogEntryPayload`/`readLogEntry` for an entry, `readLogDefinitions` for the configuration — which is not a collection of its own but two JSON strings, `customLogDefinitions` and `favoriteLogDefinitions`, that the app projects onto `user_profile` — plus `resolveLogDefinitionLabel` and `isUserLogDefinitionId`. `UserProfilePayload` documents the two new optional fields. As with `UserProfilePayload`, none of it is a request validator: every collection still shares one route and one open `payload` schema, so a newer client can add a field without 400-ing against an older server.

  The MCP server gains `list_log_entries` (day-range and definition filters, rows decorated with `recordedAtTz` and — for the definitions the user authored or renamed — `definitionLabel`), and `query_collection` accepts `log_entries`.

## 0.13.0

### Minor Changes

- [#34](https://github.com/zykeco/sync/pull/34) [`69d266f`](https://github.com/zykeco/sync/commit/69d266f2bf9ee58bc21158ce7651cdce94b7b551) Thanks [@ps73](https://github.com/ps73)! - Expose the user's display preferences to MCP clients.

  `user_profile` payloads now carry the preferences the mobile app previously kept
  on-device only: unit choices (measurement system, energy unit, duration and
  clock format), app language, week start, and the score display mode — which is
  how a user opts out of seeing the Ready Score at all.

  `@zykeco/sync-protocol` gains `UserProfilePayload`, `readUserPreferences`,
  `renderPreferenceInstructions` and `hidesReadyScore`. This is the first typed
  payload in the package, and it is deliberately **read-side only**: it is not
  wired into `RecordsBatchWrite`, every field is optional, and an absent field
  narrows to `null` rather than a default, so an older client is never
  misrepresented.

  The MCP server returns the preferences on every `tools/call` and in the
  `initialize` instructions, and withholds `ready_score` rows entirely when the
  user has hidden that score.

## 0.12.0

### Minor Changes

- [`b17a163`](https://github.com/zykeco/sync/commit/b17a1631d395c9004080141757ed6c94980b9af2) Thanks [@ps73](https://github.com/ps73)! - Add the `instant_metrics` collection (manually-entered readings — weight, blood pressure, …) to the sync allowlist, and stamp every accepted record write with a `synced_at` server-received timestamp (new column, migration `0001`). Client `updatedAt` cannot serve as a pull cursor — a delayed push carrying an older `updatedAt` would land behind a cursor another device already advanced past — so `synced_at` lays the groundwork for a future pull/read path while the schema is still cheap to evolve. Rows written before the upgrade carry `synced_at = 0`. Rows skipped by the LWW guard keep their prior `synced_at`.

  Also fixes stale doc comments left over from the schemaless-records cutover (`wipe()` scope in the client, `RecordEnvelope.id` type in the protocol).

## 0.11.0

### Minor Changes

- [#31](https://github.com/zykeco/sync/pull/31) [`57e930b`](https://github.com/zykeco/sync/commit/57e930b4530ac4eb2f920215a511c7c32f68b099) Thanks [@ps73](https://github.com/ps73)! - Make sync storage schemaless. All per-entity tables, stores, routes, and TypeBox schemas are collapsed into a single generic `records` table and one `RecordEnvelope` (`collection`, `id`, `updatedAt`, `payloadVersion`, `payload`, optional `attachment`). A mobile schema change no longer requires a matching server change — domain fields live in the opaque JSON `payload`.

  **Breaking.** The wire protocol, HTTP endpoints, client `SyncData`/`SyncDeletions`/`PushResult` shapes, and the DB schema all change. Sync is now `POST /v1/sync/{collection}/(batch|delete)`; the activity heart-rate stream moves into an `attachment` column and the `activityHeartRate` namespace is removed. Cutover is drop-the-DB-and-resync (no data migration) — see `apps/sync-server/docs/mobile-migration.md`.

## 0.7.1

### Patch Changes

- [#27](https://github.com/zykeco/sync/pull/27) [`f6fb376`](https://github.com/zykeco/sync/commit/f6fb3764f2194f23bf189697e0b5230b8c866138) Thanks [@ps73](https://github.com/ps73)! - Add optional `disturbances` field to the sleep session payload (`SleepSessionPayloadV1`) plus the `SleepDisturbance` schema. Disturbances are bridged micro-awakenings recorded as a separate, overlapping layer alongside `cycles`. The field is optional for backward compatibility; the sync server stores it transparently in the opaque payload blob (no server change).

## 0.7.0

### Minor Changes

- [`925f1da`](https://github.com/zykeco/sync/commit/925f1da593cf1ec34d2c4cd6063276ccf01299a5) Thanks [@ps73](https://github.com/ps73)! - Add activities and activity heart rate sync namespaces

## 0.6.0

### Minor Changes

- [#19](https://github.com/zykeco/sync/pull/19) [`5198531`](https://github.com/zykeco/sync/commit/5198531049c560771cab952c4ae86ca402da50dc) Thanks [@ps73](https://github.com/ps73)! - Add optional `metadata` field to `WeeklyMetricWrite` schema for carrying per-metric structured metadata (e.g. VO2max confidence factors) through the sync pipeline.

## 0.5.0

### Minor Changes

- [`9cc1917`](https://github.com/zykeco/sync/commit/9cc19171501819de4a2be582ccf2137987c8fe68) Thanks [@ps73](https://github.com/ps73)! - Add sync support for five new namespaces: `user-timezones`, `user-profile`, `daily-stress-burden`, `heart-rate-minute`, and `hr-zone-history`. Each ships TypeBox wire schemas, a server-core `Store` interface, a libsql-backed store, `POST /batch` + `POST /delete` routes, and is included in `/wipe`. The `WipeAck.wiped` payload and `WipeResult` now include the five new counters.

## 0.4.0

### Minor Changes

- [`94abda5`](https://github.com/zykeco/sync/commit/94abda5e73320b0fb8087847439c4f7e72304e9c) Thanks [@ps73](https://github.com/ps73)! - Version alignment with `@zykeco/sync-server@0.4.0`.

  No functional changes in these three packages since `0.3.0`. Bumped to keep the family on a single version line so self-hosters can pin one number across protocol, server-core, sync-client, and sync-server.

## 0.3.0

### Minor Changes

- [#6](https://github.com/zykeco/sync/pull/6) [`216f707`](https://github.com/zykeco/sync/commit/216f70724e32a1e9204be8d090dc7dc3d094cf83) Thanks [@ps73](https://github.com/ps73)! - Align with mobile schema; add hard-delete via `deletions` and return stored/deleted ids.

  **Breaking — schema + wire + return shape.**
  - All entities now use a client-generated INTEGER `id` as primary key (no autoincrement). `daily_metrics`/`weekly_metrics` keep `(date, metric_key)` as a unique index, `sleep_sessions` keeps the schemaless envelope.
  - Drop the `Ms` suffix on every timestamp column and wire field: `createdAtMs` → `createdAt`, `updatedAtMs` → `updatedAt`, `receivedAtMs` → `receivedAt`. Values stay epoch ms.
  - Remove soft-delete: drop `deletedAtMs` from `sleep_sessions` entirely. Deletes are now hard.
  - New `deletions` on `client.sync()`: `{ dailyMetrics?: number[]; weeklyMetrics?: number[]; sleepSessions?: number[] }`. Runs **before** upserts, in parallel across namespaces. Deleting a missing id is a silent success.
  - New server endpoints `POST /v1/sync/{namespace}/delete` with `{ ids: number[] }` → `{ deleted: number[], serverNowMs }`.
  - Batch upsert response shape: `{ written: number, serverNowMs }` → `{ stored: number[], serverNowMs }`.
  - `PushResult` becomes `{ stored: { … ids[] }; deleted: { … ids[] }; serverNowMs }`.
  - `data` is now optional on `client.sync()` (a deletion-only call is valid).

- [#6](https://github.com/zykeco/sync/pull/6) [`216f707`](https://github.com/zykeco/sync/commit/216f70724e32a1e9204be8d090dc7dc3d094cf83) Thanks [@ps73](https://github.com/ps73)! - Add destructive `wipe` endpoint and `client.wipe()` method.
  - New `POST /v1/sync/wipe` route. Requires write secret + `{ confirm: "wipe-all-data" }` in the body. Returns `{ wiped: { dailyMetrics, weeklyMetrics, sleepSessions }, serverNowMs }` (counts deleted per namespace).
  - New `wipeAll()` method on each store interface.
  - New `client.wipe({ url, secret })` method on the sync client. Shares the serialization queue with `sync()` and reuses the same handshake/auth probe.
  - Exports `WipeRequest`, `WipeAck`, `WIPE_CONFIRM_TOKEN` from `@zykeco/sync-protocol`.
  - Blobs are not touched — only the three sync namespaces.

## 0.2.0

### Minor Changes

- [#4](https://github.com/zykeco/sync/pull/4) [`82ea0e1`](https://github.com/zykeco/sync/commit/82ea0e1d622b31e4ac0853aa0e58d66bee338135) Thanks [@ps73](https://github.com/ps73)! - Align with mobile schema; add hard-delete via `deletions` and return stored/deleted ids.

  **Breaking — schema + wire + return shape.**
  - All entities now use a client-generated INTEGER `id` as primary key (no autoincrement). `daily_metrics`/`weekly_metrics` keep `(date, metric_key)` as a unique index, `sleep_sessions` keeps the schemaless envelope.
  - Drop the `Ms` suffix on every timestamp column and wire field: `createdAtMs` → `createdAt`, `updatedAtMs` → `updatedAt`, `receivedAtMs` → `receivedAt`. Values stay epoch ms.
  - Remove soft-delete: drop `deletedAtMs` from `sleep_sessions` entirely. Deletes are now hard.
  - New `deletions` on `client.sync()`: `{ dailyMetrics?: number[]; weeklyMetrics?: number[]; sleepSessions?: number[] }`. Runs **before** upserts, in parallel across namespaces. Deleting a missing id is a silent success.
  - New server endpoints `POST /v1/sync/{namespace}/delete` with `{ ids: number[] }` → `{ deleted: number[], serverNowMs }`.
  - Batch upsert response shape: `{ written: number, serverNowMs }` → `{ stored: number[], serverNowMs }`.
  - `PushResult` becomes `{ stored: { … ids[] }; deleted: { … ids[] }; serverNowMs }`.
  - `data` is now optional on `client.sync()` (a deletion-only call is valid).

## 0.1.0

### Minor Changes

- [#2](https://github.com/zykeco/sync/pull/2) [`d7f90e7`](https://github.com/zykeco/sync/commit/d7f90e7233ca5e02fc698a6839b454234ae87846) Thanks [@ps73](https://github.com/ps73)! - Updated sleep_sessions to use JSON column type

- [`746e6d7`](https://github.com/zykeco/sync/commit/746e6d786ea1f2e72a4d6ba912cf6cc885e8bec8) Thanks [@ps73](https://github.com/ps73)! - Schemaless server storage for `sleep_sessions`.

  **Breaking — wire shape change.** `SleepSessionWrite` is now an envelope: `{ id, isoDate, updatedAtMs, payloadVersion, payload, deletedAtMs? }`. All domain fields (`type`, `sleepOnsetS`, `cycles`, scoring, …) move into `payload`, which the server stores opaquely. The mobile app can now evolve sleep-session fields without a server release.
  - Server table collapses to metadata + JSON payload.
  - Adds soft-delete via `deletedAtMs` (tombstones propagate through delta-sync).
  - Adds LWW guard on upsert — older `updatedAtMs` writes do not overwrite newer rows.
  - `GET /v1/sync/sleep-sessions/range` drops the `?type=` query param (filter inside payload client-side).
  - New `makeSleepSessionWrite()` helper plus `SleepSessionPayloadV1` schema in `@zykeco/sync-protocol` for typed client-side construction.

### Patch Changes

- [#1](https://github.com/zykeco/sync/pull/1) [`06ff5bf`](https://github.com/zykeco/sync/commit/06ff5bf03982383f57a279a4c44823f24bcc746d) Thanks [@ps73](https://github.com/ps73)! - Initial publish to npm
