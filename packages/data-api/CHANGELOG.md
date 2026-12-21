# @zykeco/data-api

## 0.24.0

### Minor Changes

- [#62](https://github.com/zykeco/sync/pull/62) [`d0136d4`](https://github.com/zykeco/sync/commit/d0136d439f5aa2c16308674bc85f7aacfd9d88a0) Thanks [@ps73](https://github.com/ps73)! - Single SpO₂ readings.
  - `@zykeco/sync-protocol`: the collection `spo2_readings` (one record per reading of a Zyke Band: `measuredAtUtc`, `value`, `source` `automatic` or `on_demand`, `deviceId`) and the daily metric keys `spo2_day_avg`, `spo2_day_min` and `spo2_day_max`, all in the sharing group `body`. `SPO2_READING_SOURCES` lists the sources.
  - `@zykeco/data-api`: `GET /v1/data/spo2-readings` (`from`, `to`, `deviceId`, `source`) and the MCP read `listSpo2Readings`. `DATA_API_INDEXES` has a new index for the collection: a server that runs the list once has to run it again. `inferValueType` reads the SpO₂ daily metrics as `percent`.
  - `@zykeco/sync-server`: the MCP tool `list_spo2_readings`. Servers without this version answer 404 for the collection, and the app sends the readings once the server is updated.

  Keys and connections with `body` (`data:read:body`) read the single readings too.

### Patch Changes

- Updated dependencies [[`d0136d4`](https://github.com/zykeco/sync/commit/d0136d439f5aa2c16308674bc85f7aacfd9d88a0)]:
  - @zykeco/sync-protocol@0.24.0
  - @zykeco/server-core@0.24.0

## 0.23.0

### Minor Changes

- [#60](https://github.com/zykeco/sync/pull/60) [`1a7f3a7`](https://github.com/zykeco/sync/commit/1a7f3a7d75412dd2abf3568ed68bc0ec8fe23e3a) Thanks [@ps73](https://github.com/ps73)! - Data sharing and group scopes.
  - `@zykeco/sync-protocol`: sharing groups (`basics`, `scores`, `heart`, `heart_rate_minute`, `sleep`, `stress`, `activity`, `body`, `logs`, `assessment`), the sharing manifest and policy wire types, and the sharing rules that map every collection, metric key and embedded field to a group (`groupOfRecord`, `applySharing`, `sharingRulesJson`).
  - `@zykeco/server-core`: `sharingRowCondition` (the rules as a SQL condition over `records`), `enforceSharing` (deletes withheld records and nulls withheld embedded fields in place, in one write transaction, idempotent) and `filterBatchForSharing` (write-time filtering of a sync batch). Change feed version 2 (`CHANGE_FEED_SCHEMA_VERSION` 2): a tombstone keeps the deleted row's metric key (`record_tombstones.metric_key`, written by the delete trigger), so a deletion is withheld from a reader like its record (`SharingColumns.metricKey`). `CHANGE_FEED_MIGRATION` includes it; a store of version 1 upgrades in place with `CHANGE_FEED_UPGRADE_V2` (a Drizzle-managed server declares the column, `CHANGE_FEED_V2_TABLES`, and appends `CHANGE_FEED_V2_INSTALL`) before any change feed read or webhook dispatch: the data API's change feed and dispatcher read the column.
  - `@zykeco/data-api`: group scopes (`data:read:<group>`; `data:read` keeps meaning everything). Every read path applies the user's manifest intersected with the caller's scopes, rows in SQL and fields through `applySharing`: typed resources of a withheld group answer `403 not_shared` or `403 insufficient_scope`, mixed answers carry `meta.withheld`, `/v1/whoami` and `/v1/data/collections` add `sharing`, and cursors expire when the access changes. `createDataRoutes` takes `sharingOf`, `createMcpReader` takes `access` (and `manifest`), with `MCP_TOOL_GROUPS`, `mcpToolVisible`, `mcpQueryCollections` and `renderSharingInstructions` for the MCP servers. The conformance harness gains `setSharing` (required) and `mcp` (optional). Webhook endpoints carry the groups their bodies may hold, bodies are built under them, and a sharing change purges the webhook copies and queues `data.resync_required` with reason `sharing_changed`. A delivery stores the groups its body may contain, or `groups: null` when a row in it names no group: such a body is shown and retried only with `data:read`, sent only while the user shares everything, and purged by a narrowing to any `custom` manifest (a store reads its delivery rows from before `groups` as `null` for `records.changed`). Retrying any `records.changed` delivery, ids only included, needs data scopes covering its groups, checked in the send gate. The change feed withholds a deletion from a scoped reader by the metric key its tombstone kept, and the webhook dispatcher classifies deletions the same way, and upserts by their effective metric key even for an endpoint without records.
  - `@zykeco/sync-server`: `GET`/`PUT /v1/sync/sharing` (policy in `store_meta`, enforced on the whole store in one write transaction, 409/423/429), write-time filtering with `filtered` in the batch answer, `API_KEYS` entries `name:secret:group|group`, MCP consent with groups and scopes signed into the tokens (filtered `tools/list`, `query_collection` and instructions), and `features: ['sharing', 'scoped_keys']` on `GET /v1/health`. Migration `0004_tombstone-metric-key` upgrades the change feed to version 2 in place (tombstones keep the deleted row's metric key).

### Patch Changes

- Updated dependencies [[`1a7f3a7`](https://github.com/zykeco/sync/commit/1a7f3a7d75412dd2abf3568ed68bc0ec8fe23e3a)]:
  - @zykeco/sync-protocol@0.23.0
  - @zykeco/server-core@0.23.0

## 0.22.0

### Minor Changes

- [#58](https://github.com/zykeco/sync/pull/58) [`f063a09`](https://github.com/zykeco/sync/commit/f063a09eaae43625c5765e5be3b3fc5cdc8b9f3f) Thanks [@ps73](https://github.com/ps73)! - The MCP tools give scores on the scale the app shows. Ready, Load and the Load parts (daily metrics, any spelling, baselines included), the sleep-session `sleepScore` and the activity `loadScore`, `cardioLoad` and `movementLoad` are stored at ten times the app value; `createMcpReader` now divides them, so AI clients read 7.1 instead of 71. The daily `sleep_score` and every other value stay as stored. REST, webhooks and `query_collection` keep the stored values. `SCORE_SCALE_NOTE` now says the typed tools' scores are on the app scale (it no longer asks clients to divide), and the new `STORED_SCORE_NOTE` tells clients that `query_collection` is unconverted.

### Patch Changes

- Updated dependencies [[`f063a09`](https://github.com/zykeco/sync/commit/f063a09eaae43625c5765e5be3b3fc5cdc8b9f3f)]:
  - @zykeco/sync-protocol@0.22.0
  - @zykeco/server-core@0.22.0

## 0.21.1

### Patch Changes

- [#56](https://github.com/zykeco/sync/pull/56) [`d6763d0`](https://github.com/zykeco/sync/commit/d6763d02281672b8a4a95b416e153e6d2af11415) Thanks [@ps73](https://github.com/ps73)! - Tell AI clients how a stored score maps to the app. Ready, Sleep and Load, and the Load parts, are stored at ten times the value the app shows (71 is shown as 7.1), so clients quoted them as integers out of 100. The new `SCORE_SCALE_NOTE` says to divide by 10 and give one decimal; the `numbers` guidance, the score-carrying tool descriptions of the self-hosted server and the REST schema descriptions carry it. The `wording` and `hide` modes now say "never the numeric value".

- Updated dependencies [[`d6763d0`](https://github.com/zykeco/sync/commit/d6763d02281672b8a4a95b416e153e6d2af11415)]:
  - @zykeco/sync-protocol@0.21.1
  - @zykeco/server-core@0.21.1

## 0.21.0

### Minor Changes

- [#54](https://github.com/zykeco/sync/pull/54) [`187bb1b`](https://github.com/zykeco/sync/commit/187bb1bc5575e287797f9fbf8ebd73c59bc1d6ac) Thanks [@ps73](https://github.com/ps73)! - The weekly Assessment syncs and reads. Two new collections: `assessment_snapshots` (one row per Monday, id = `weekStartIsoDate`, with the score from -5.0 to +5.0, the scores of the last 4 weeks and the weeks before them, band, trend and the calibration flag) and `assessment_metrics` (one row per metric and Monday, id = `<metricKey>:<weekStartIsoDate>`, with the `computedAtUtc` of its snapshot, raw values, ratings, coverage, method, confidence, weight and the reference anchors in force that week). `@zykeco/sync-protocol` adds the open payload schemas, the read-side narrowing `readAssessmentSnapshot` and `readAssessmentMetric`, `assessmentMetricRecordId`, `parseAssessmentAnchors`, `metricBelongsToSnapshot` (a metric row belongs to a snapshot only when both carry the same `computedAtUtc`, since the two collections sync separately), the band, trend, domain and direction vocabularies, `joinOr` (a vocabulary as "a, b or c"), and an Assessment line in the score guidance of `renderPreferenceInstructions` (hiding the Ready Score never hides it). `@zykeco/data-api` adds the REST resources `/v1/data/assessments` and `/v1/data/assessment-metrics` (ranges on `weekStartIsoDate`, a `metric` filter on the metrics) and `createMcpReader().listAssessments`; both answer `anchors` as an object or null (JSON text of an object is parsed, malformed text, scalars and arrays read as null). The self-hosted server adds the MCP tool `list_assessments`: snapshots newest first, each with the metric rows of the same computation (equal `computedAtUtc`) nested unless `includeMetrics` is false, filtered by `from`/`to` (inclusive) and to some metrics with `metric`, the metrics' `anchors` and `source` only with `includeReferences`, 26 weeks by default and at most 52 with the metrics nested (200 without). Its description states, whatever the synced preferences, that the Assessment is not a biological age, a health status or a risk.

### Patch Changes

- Updated dependencies [[`187bb1b`](https://github.com/zykeco/sync/commit/187bb1bc5575e287797f9fbf8ebd73c59bc1d6ac)]:
  - @zykeco/sync-protocol@0.21.0
  - @zykeco/server-core@0.21.0

## 0.20.0

### Minor Changes

- [#52](https://github.com/zykeco/sync/pull/52) [`c5c0ac0`](https://github.com/zykeco/sync/commit/c5c0ac0c31f953989b8b584cfa492ee15f9e375f) Thanks [@ps73](https://github.com/ps73)! - The MCP tools now read through the read layer of `@zykeco/data-api`. New exports: `createMcpReader(client, options)`, the reads behind every MCP tool in the shapes the tools answer with (one read transaction per call with the profile and the timezone history), each answered as an `McpRead` that carries the preferences the read saw, and `isMcpRead`; `readInContext`, which reads with that context but needs no change feed in the store; `loadUserPreferences`; `withCanonicalMetricKey`, `METRIC_KEY_COLLECTIONS` and `TIMEZONES_STATEMENT`. The self-hosted server's MCP tools keep their names, schemas, descriptions and answers, with one change: while the user hides the Ready Score, its rows are filtered in SQL before the limit, so a page is filled from the rows behind them instead of coming back short; and a timezone row without a numeric `effectiveFrom` is left out of the history instead of decorating instants before the first valid row.

### Patch Changes

- Updated dependencies []:
  - @zykeco/sync-protocol@0.20.0
  - @zykeco/server-core@0.20.0

## 0.19.0

### Minor Changes

- [#49](https://github.com/zykeco/sync/pull/49) [`9e6a909`](https://github.com/zykeco/sync/commit/9e6a909bb5f36c98272fc16d6eda671ce326455f) Thanks [@ps73](https://github.com/ps73)! - `POST /v1/webhooks/{id}/test` now queues the `webhook.test` delivery and answers `202` with the pending delivery, instead of sending it inside the request and answering `200` after the attempt. The server's delivery worker sends it on its next tick, like every other delivery, so the request no longer sends or awaits its own delivery. The answer is built inside the send gate, so it is always the accepted, pending delivery. Read the outcome from the delivery log. The README notes that webhooks are a Zyke Cloud feature, not mounted by the self-hosted server.

### Patch Changes

- Updated dependencies []:
  - @zykeco/sync-protocol@0.19.0
  - @zykeco/server-core@0.19.0

## 0.18.0

### Minor Changes

- [#48](https://github.com/zykeco/sync/pull/48) [`bf0f51f`](https://github.com/zykeco/sync/commit/bf0f51f75a67b71275d64c42cc4e2e3dd0ad60d7) Thanks [@ps73](https://github.com/ps73)! - Add the webhook management routes (`createWebhookRoutes`, `/v1/webhooks`): list, create, update, delete, rotate the secret, send a test, read the delivery log and retry a delivery, with the plan's scope rules for health data. Configuration changes cancel the deliveries queued under the old configuration and rebuild their range (`WebhookManagementStore.replaceEndpoint`). A server without a management store answers `405 managed_by_environment` to endpoint writes. The OpenAPI document lists the routes and the event bodies (top-level `webhooks`), and the conformance suite gains the webhook cases (`ConformanceHarness.webhooks`).

- [#46](https://github.com/zykeco/sync/pull/46) [`1619cff`](https://github.com/zykeco/sync/commit/1619cff1bfb352f21ab10e2dde5b503f78f7c09a) Thanks [@ps73](https://github.com/ps73)! - Webhook core: Standard Webhooks signing and verification (`webhookHeaders`, `verifyWebhook`, `generateWebhookSecret`), the events (`records.changed`, `data.wiped`, `data.resync_required`, `webhook.test`) and their builders, the `WebhookStore` contract with an in-memory reference implementation, and `createWebhookEngine()`: dispatch from the change feed with a compare-and-swap commit, attempts on the retry schedule, epoch and revision checks before every attempt, and auto-disable after 5 days of failures.

### Patch Changes

- Updated dependencies []:
  - @zykeco/sync-protocol@0.18.0
  - @zykeco/server-core@0.18.0

## 0.17.0

### Minor Changes

- [#43](https://github.com/zykeco/sync/pull/43) [`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3) Thanks [@ps73](https://github.com/ps73)! - New package `@zykeco/data-api`: the REST data API both Zyke sync servers mount. It holds the read layer over the `records` table (typed resources, raw records, the change feed, timezone decoration, Load metric key aliases, score hiding in SQL), `createDataRoutes()` for `/v1/data/*`, `/v1/whoami` and `/v1/openapi.json`, the OpenAPI document generated from TypeBox schemas, and a framework-neutral conformance suite (`@zykeco/data-api/conformance`).

  `@zykeco/sync-protocol`: a hidden Ready Score now also withholds its baselines (`ready_score_7d`, `_30d`, `_90d`) and calculation marker; `isReadyScoreMetricKey()` is the shared rule. This fixes the MCP tools, which returned the baselines of a hidden score.

### Patch Changes

- [#45](https://github.com/zykeco/sync/pull/45) [`2718898`](https://github.com/zykeco/sync/commit/27188983d604c571496868805b307524d0abea89) Thanks [@ps73](https://github.com/ps73)! - The conformance suite now covers a legacy integer-id Ready Score row (withheld from lists and the change feed while the score is hidden, its deletion emitted, unlike a text-keyed score deletion). `DATA_API_INDEXES` is unchanged: heart rate minutes and activities keep reading through the indexes both servers ship.

- Updated dependencies [[`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3)]:
  - @zykeco/sync-protocol@0.17.0
  - @zykeco/server-core@0.17.0
