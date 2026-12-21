# @zykeco/sync-server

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
  - @zykeco/data-api@0.24.0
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
  - @zykeco/data-api@0.23.0

## 0.22.0

### Minor Changes

- [#58](https://github.com/zykeco/sync/pull/58) [`f063a09`](https://github.com/zykeco/sync/commit/f063a09eaae43625c5765e5be3b3fc5cdc8b9f3f) Thanks [@ps73](https://github.com/ps73)! - The MCP tools give scores on the scale the app shows. Ready, Load and the Load parts (daily metrics, any spelling, baselines included), the sleep-session `sleepScore` and the activity `loadScore`, `cardioLoad` and `movementLoad` are stored at ten times the app value; `createMcpReader` now divides them, so AI clients read 7.1 instead of 71. The daily `sleep_score` and every other value stay as stored. REST, webhooks and `query_collection` keep the stored values. `SCORE_SCALE_NOTE` now says the typed tools' scores are on the app scale (it no longer asks clients to divide), and the new `STORED_SCORE_NOTE` tells clients that `query_collection` is unconverted.

### Patch Changes

- Updated dependencies [[`f063a09`](https://github.com/zykeco/sync/commit/f063a09eaae43625c5765e5be3b3fc5cdc8b9f3f)]:
  - @zykeco/sync-protocol@0.22.0
  - @zykeco/data-api@0.22.0
  - @zykeco/server-core@0.22.0

## 0.21.1

### Patch Changes

- [#56](https://github.com/zykeco/sync/pull/56) [`d6763d0`](https://github.com/zykeco/sync/commit/d6763d02281672b8a4a95b416e153e6d2af11415) Thanks [@ps73](https://github.com/ps73)! - Tell AI clients how a stored score maps to the app. Ready, Sleep and Load, and the Load parts, are stored at ten times the value the app shows (71 is shown as 7.1), so clients quoted them as integers out of 100. The new `SCORE_SCALE_NOTE` says to divide by 10 and give one decimal; the `numbers` guidance, the score-carrying tool descriptions of the self-hosted server and the REST schema descriptions carry it. The `wording` and `hide` modes now say "never the numeric value".

- Updated dependencies [[`d6763d0`](https://github.com/zykeco/sync/commit/d6763d02281672b8a4a95b416e153e6d2af11415)]:
  - @zykeco/sync-protocol@0.21.1
  - @zykeco/data-api@0.21.1
  - @zykeco/server-core@0.21.1

## 0.21.0

### Minor Changes

- [#54](https://github.com/zykeco/sync/pull/54) [`187bb1b`](https://github.com/zykeco/sync/commit/187bb1bc5575e287797f9fbf8ebd73c59bc1d6ac) Thanks [@ps73](https://github.com/ps73)! - The weekly Assessment syncs and reads. Two new collections: `assessment_snapshots` (one row per Monday, id = `weekStartIsoDate`, with the score from -5.0 to +5.0, the scores of the last 4 weeks and the weeks before them, band, trend and the calibration flag) and `assessment_metrics` (one row per metric and Monday, id = `<metricKey>:<weekStartIsoDate>`, with the `computedAtUtc` of its snapshot, raw values, ratings, coverage, method, confidence, weight and the reference anchors in force that week). `@zykeco/sync-protocol` adds the open payload schemas, the read-side narrowing `readAssessmentSnapshot` and `readAssessmentMetric`, `assessmentMetricRecordId`, `parseAssessmentAnchors`, `metricBelongsToSnapshot` (a metric row belongs to a snapshot only when both carry the same `computedAtUtc`, since the two collections sync separately), the band, trend, domain and direction vocabularies, `joinOr` (a vocabulary as "a, b or c"), and an Assessment line in the score guidance of `renderPreferenceInstructions` (hiding the Ready Score never hides it). `@zykeco/data-api` adds the REST resources `/v1/data/assessments` and `/v1/data/assessment-metrics` (ranges on `weekStartIsoDate`, a `metric` filter on the metrics) and `createMcpReader().listAssessments`; both answer `anchors` as an object or null (JSON text of an object is parsed, malformed text, scalars and arrays read as null). The self-hosted server adds the MCP tool `list_assessments`: snapshots newest first, each with the metric rows of the same computation (equal `computedAtUtc`) nested unless `includeMetrics` is false, filtered by `from`/`to` (inclusive) and to some metrics with `metric`, the metrics' `anchors` and `source` only with `includeReferences`, 26 weeks by default and at most 52 with the metrics nested (200 without). Its description states, whatever the synced preferences, that the Assessment is not a biological age, a health status or a risk.

### Patch Changes

- Updated dependencies [[`187bb1b`](https://github.com/zykeco/sync/commit/187bb1bc5575e287797f9fbf8ebd73c59bc1d6ac)]:
  - @zykeco/sync-protocol@0.21.0
  - @zykeco/data-api@0.21.0
  - @zykeco/server-core@0.21.0

## 0.20.0

### Minor Changes

- [#52](https://github.com/zykeco/sync/pull/52) [`c5c0ac0`](https://github.com/zykeco/sync/commit/c5c0ac0c31f953989b8b584cfa492ee15f9e375f) Thanks [@ps73](https://github.com/ps73)! - The MCP tools now read through the read layer of `@zykeco/data-api`. New exports: `createMcpReader(client, options)`, the reads behind every MCP tool in the shapes the tools answer with (one read transaction per call with the profile and the timezone history), each answered as an `McpRead` that carries the preferences the read saw, and `isMcpRead`; `readInContext`, which reads with that context but needs no change feed in the store; `loadUserPreferences`; `withCanonicalMetricKey`, `METRIC_KEY_COLLECTIONS` and `TIMEZONES_STATEMENT`. The self-hosted server's MCP tools keep their names, schemas, descriptions and answers, with one change: while the user hides the Ready Score, its rows are filtered in SQL before the limit, so a page is filled from the rows behind them instead of coming back short; and a timezone row without a numeric `effectiveFrom` is left out of the history instead of decorating instants before the first valid row.

- [#51](https://github.com/zykeco/sync/pull/51) [`510d497`](https://github.com/zykeco/sync/commit/510d497444a8369061f020f5657a4287e9a2504b) Thanks [@ps73](https://github.com/ps73)! - Mount the shared REST data API (`@zykeco/data-api`): `/v1/whoami`, `/v1/openapi.json` and every `/v1/data/*` endpoint, the same API Zyke Cloud serves, without webhooks. `READ_SECRET` and `WRITE_SECRET` grant `data:read`, and the new `API_KEYS` variable (`name:secret` pairs, each secret one bearer token of at least 32 characters, distinct from the other secrets and `MCP_TOKEN_SECRET`) adds read-only keys. `REST_API_ENABLED` takes `true` or `false` (default `true`, anything else stops startup); `false` leaves the paths unmounted. The sync routes now accept only an exact `Bearer <token>` header. Migrations now also create the data API's read indexes, and the server prunes change feed tombstones older than 90 days at start and daily. `zyke-sync-startup` keeps every `.env` line it does not own (such as `API_KEYS` and `MCP_*`) instead of rewriting the file with only its four keys, and never edits a line inside a multiline value. `.env.example` no longer ships usable placeholder secrets.

### Patch Changes

- Updated dependencies [[`c5c0ac0`](https://github.com/zykeco/sync/commit/c5c0ac0c31f953989b8b584cfa492ee15f9e375f)]:
  - @zykeco/data-api@0.20.0
  - @zykeco/sync-protocol@0.20.0
  - @zykeco/server-core@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies []:
  - @zykeco/sync-protocol@0.19.0
  - @zykeco/server-core@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies []:
  - @zykeco/sync-protocol@0.18.0
  - @zykeco/server-core@0.18.0

## 0.17.0

### Minor Changes

- [#43](https://github.com/zykeco/sync/pull/43) [`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3) Thanks [@ps73](https://github.com/ps73)! - New package `@zykeco/data-api`: the REST data API both Zyke sync servers mount. It holds the read layer over the `records` table (typed resources, raw records, the change feed, timezone decoration, Load metric key aliases, score hiding in SQL), `createDataRoutes()` for `/v1/data/*`, `/v1/whoami` and `/v1/openapi.json`, the OpenAPI document generated from TypeBox schemas, and a framework-neutral conformance suite (`@zykeco/data-api/conformance`).

  `@zykeco/sync-protocol`: a hidden Ready Score now also withholds its baselines (`ready_score_7d`, `_30d`, `_90d`) and calculation marker; `isReadyScoreMetricKey()` is the shared rule. This fixes the MCP tools, which returned the baselines of a hidden score.

### Patch Changes

- Updated dependencies [[`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3)]:
  - @zykeco/sync-protocol@0.17.0
  - @zykeco/server-core@0.17.0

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

### Patch Changes

- Updated dependencies [[`4292107`](https://github.com/zykeco/sync/commit/429210731749f55fd15ca3cc3eb2ce446a1b2881)]:
  - @zykeco/sync-protocol@0.16.0
  - @zykeco/server-core@0.16.0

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

### Patch Changes

- Updated dependencies [[`a3ef559`](https://github.com/zykeco/sync/commit/a3ef55913ea4b33748ad5aedd293c2fc388acfee)]:
  - @zykeco/server-core@0.15.0

## 0.14.0

### Minor Changes

- [#36](https://github.com/zykeco/sync/pull/36) [`b1d2a7f`](https://github.com/zykeco/sync/commit/b1d2a7f710a7ea0acd32b239725992d3744017c8) Thanks [@ps73](https://github.com/ps73)! - Add the `log_entries` collection — Daily Log entries, the things a user logged for a given day (medication, supplements, illness, a late meal, …) — to the sync allowlist. As with `instant_metrics`, that is the whole server-side change: no table, no route and no migration, because the schemaless `records` store accepts a collection the moment its name is known.

  **Self-hosters must upgrade before installing the mobile release that syncs the Daily Log.** An older server answers 404 `unknown collection` for `log_entries`, and the client treats any per-collection failure as a failed flush, so sync stalls for that user. Nothing is lost: no cursor advances, and the next write retries the whole flush, which succeeds once the server is upgraded.

  `@zykeco/sync-protocol` gains the read-side helpers both the self-hosted and the hosted MCP server narrow the Log with: `LogEntryPayload`/`readLogEntry` for an entry, `readLogDefinitions` for the configuration — which is not a collection of its own but two JSON strings, `customLogDefinitions` and `favoriteLogDefinitions`, that the app projects onto `user_profile` — plus `resolveLogDefinitionLabel` and `isUserLogDefinitionId`. `UserProfilePayload` documents the two new optional fields. As with `UserProfilePayload`, none of it is a request validator: every collection still shares one route and one open `payload` schema, so a newer client can add a field without 400-ing against an older server.

  The MCP server gains `list_log_entries` (day-range and definition filters, rows decorated with `recordedAtTz` and — for the definitions the user authored or renamed — `definitionLabel`), and `query_collection` accepts `log_entries`.

### Patch Changes

- Updated dependencies [[`b1d2a7f`](https://github.com/zykeco/sync/commit/b1d2a7f710a7ea0acd32b239725992d3744017c8)]:
  - @zykeco/server-core@0.14.0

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

### Patch Changes

- Updated dependencies []:
  - @zykeco/server-core@0.13.0

## 0.12.0

### Minor Changes

- [`b17a163`](https://github.com/zykeco/sync/commit/b17a1631d395c9004080141757ed6c94980b9af2) Thanks [@ps73](https://github.com/ps73)! - Add the `instant_metrics` collection (manually-entered readings — weight, blood pressure, …) to the sync allowlist, and stamp every accepted record write with a `synced_at` server-received timestamp (new column, migration `0001`). Client `updatedAt` cannot serve as a pull cursor — a delayed push carrying an older `updatedAt` would land behind a cursor another device already advanced past — so `synced_at` lays the groundwork for a future pull/read path while the schema is still cheap to evolve. Rows written before the upgrade carry `synced_at = 0`. Rows skipped by the LWW guard keep their prior `synced_at`.

  Also fixes stale doc comments left over from the schemaless-records cutover (`wipe()` scope in the client, `RecordEnvelope.id` type in the protocol).

### Patch Changes

- Updated dependencies [[`b17a163`](https://github.com/zykeco/sync/commit/b17a1631d395c9004080141757ed6c94980b9af2)]:
  - @zykeco/server-core@0.12.0

## 0.11.0

### Minor Changes

- [#31](https://github.com/zykeco/sync/pull/31) [`57e930b`](https://github.com/zykeco/sync/commit/57e930b4530ac4eb2f920215a511c7c32f68b099) Thanks [@ps73](https://github.com/ps73)! - Make sync storage schemaless. All per-entity tables, stores, routes, and TypeBox schemas are collapsed into a single generic `records` table and one `RecordEnvelope` (`collection`, `id`, `updatedAt`, `payloadVersion`, `payload`, optional `attachment`). A mobile schema change no longer requires a matching server change — domain fields live in the opaque JSON `payload`.

  **Breaking.** The wire protocol, HTTP endpoints, client `SyncData`/`SyncDeletions`/`PushResult` shapes, and the DB schema all change. Sync is now `POST /v1/sync/{collection}/(batch|delete)`; the activity heart-rate stream moves into an `attachment` column and the `activityHeartRate` namespace is removed. Cutover is drop-the-DB-and-resync (no data migration) — see `apps/sync-server/docs/mobile-migration.md`.

### Patch Changes

- Updated dependencies [[`57e930b`](https://github.com/zykeco/sync/commit/57e930b4530ac4eb2f920215a511c7c32f68b099)]:
  - @zykeco/server-core@0.11.0

## 0.10.1

### Patch Changes

- [`fbb81e7`](https://github.com/zykeco/sync/commit/fbb81e746ffd32b2b878c5de8354c3d2d5db0c3c) Thanks [@ps73](https://github.com/ps73)! - Bump dependencies

## 0.10.0

### Minor Changes

- [`ccc7c8a`](https://github.com/zykeco/sync/commit/ccc7c8aadee36638900a212834da7d2a162e8e8e) Thanks [@ps73](https://github.com/ps73)! - Cascade `activity_heart_rate` deletion when deleting activities. `deleteBatch` now removes each activity's HR series alongside the activity, so the already-synced per-activity samples are no longer orphaned server-side (there is no FK cascade, and the client can't tombstone HR rows individually).

## 0.9.0

### Minor Changes

- [#23](https://github.com/zykeco/sync/pull/23) [`38207a1`](https://github.com/zykeco/sync/commit/38207a166769b0c17e90e864b0d2dcbf53693191) Thanks [@ps73](https://github.com/ps73)! - Add OAuth refresh token support to the MCP server.

  The `authorization_code` grant now also returns a `refresh_token`, and the token endpoint accepts `grant_type=refresh_token` to mint a new access token without re-running the consent flow — so MCP clients (claude.ai, Claude Code) no longer need a fresh login every time the access token expires.

  Refresh tokens are stateless (HMAC-signed, with the issuing `client_id` and expiry bound into the signature): they survive server restarts and slide forward on each use, capped by an absolute chain lifetime. Each refresh re-issues a new refresh token. Because the design is stateless, this is sliding re-issuance rather than reuse-detected rotation: a presented refresh token stays valid until its own expiry. The `refresh_token` grant is advertised in the discovery metadata and the DCR registration response.

  New env vars: `MCP_REFRESH_ENABLED` (default `true`), `MCP_REFRESH_TTL_SECONDS` (default 30 d), `MCP_REFRESH_MAX_TTL_SECONDS` (default 90 d).

  Note: because refresh tokens are stateless, individual tokens cannot be revoked before they expire — rotate `MCP_TOKEN_SECRET` to invalidate all outstanding tokens at once.

  Hardening: the new refresh-token TTL env vars are validated at startup (positive integers; `MCP_REFRESH_MAX_TTL_SECONDS >= MCP_REFRESH_TTL_SECONDS`), and `MCP_TOKEN_SECRET` must now be at least 32 characters since it protects long-lived refresh tokens. Deployments with a shorter secret will fail fast on startup — set a longer one (e.g. `openssl rand -hex 32`).

## 0.8.1

### Patch Changes

- Updated dependencies [[`925f1da`](https://github.com/zykeco/sync/commit/925f1da593cf1ec34d2c4cd6063276ccf01299a5)]:
  - @zykeco/sync-protocol@0.7.0
  - @zykeco/server-core@0.6.0

## 0.8.0

### Minor Changes

- [#19](https://github.com/zykeco/sync/pull/19) [`5198531`](https://github.com/zykeco/sync/commit/5198531049c560771cab952c4ae86ca402da50dc) Thanks [@ps73](https://github.com/ps73)! - Add optional `metadata` field to `WeeklyMetricWrite` schema for carrying per-metric structured metadata (e.g. VO2max confidence factors) through the sync pipeline.

### Patch Changes

- Updated dependencies [[`5198531`](https://github.com/zykeco/sync/commit/5198531049c560771cab952c4ae86ca402da50dc)]:
  - @zykeco/sync-protocol@0.6.0
  - @zykeco/server-core@0.5.1

## 0.7.3

### Patch Changes

- [#17](https://github.com/zykeco/sync/pull/17) [`df3a563`](https://github.com/zykeco/sync/commit/df3a56360a70525f7fd87d74a43d49e476abeb5b) Thanks [@ps73](https://github.com/ps73)! - feat(mcp): add `PUBLIC_URL` env var for OAuth issuer override

  When the server runs behind a TLS-terminating reverse proxy, the
  `X-Forwarded-Proto` fallback only works if the proxy is correctly
  configured to send it — fragile in practice. Set `PUBLIC_URL` (e.g.
  `https://sync.example.com`) and the OAuth issuer, discovery endpoints,
  and `WWW-Authenticate: resource_metadata=…` pointer all derive from it.

  Precedence:
  1. `PUBLIC_URL` (recommended for production)
  2. `X-Forwarded-Proto` + `X-Forwarded-Host` from the proxy
  3. The raw request URL (works for local dev / tests)

  See `apps/sync-server/README.md` for the full MCP setup walkthrough.

## 0.7.2

### Patch Changes

- [#15](https://github.com/zykeco/sync/pull/15) [`d9dedfb`](https://github.com/zykeco/sync/commit/d9dedfbfa12ae3dab50ba1bd5989572ca294fc69) Thanks [@ps73](https://github.com/ps73)! - fix(mcp): honor X-Forwarded-Proto / X-Forwarded-Host in discovery URLs

  When the server runs behind a TLS-terminating reverse proxy (the typical
  self-host deployment), discovery documents advertised `http://…`
  endpoints because Node only sees the proxy's plain-HTTP forward. MCP
  clients then tried to fetch `http://…/mcp/authorize` and failed with
  "Couldn't reach the MCP server".

  The issuer URL is now derived from `X-Forwarded-Proto` and
  `X-Forwarded-Host` when present, falling back to the request URL
  otherwise. Affects:
  - `/.well-known/oauth-authorization-server`
  - `/.well-known/oauth-protected-resource`
  - `WWW-Authenticate: Bearer resource_metadata=…` on 401 responses

## 0.7.1

### Patch Changes

- [#13](https://github.com/zykeco/sync/pull/13) [`af8976a`](https://github.com/zykeco/sync/commit/af8976a929d791522f5546c1d5d08422b9e106b0) Thanks [@ps73](https://github.com/ps73)! - fix(mcp): handle GET / OPTIONS / DELETE on /mcp + add CORS

  Claude.ai's MCP connector probes the resource URL with GET (per the
  Streamable HTTP transport spec) and OPTIONS (CORS preflight) before
  issuing a POST. The server was returning 404 for both, which claude.ai
  surfaces as "Couldn't reach the MCP server".
  - `GET /mcp` without auth → 401 with `WWW-Authenticate`
  - `GET /mcp` with valid auth → 405 + `Allow: POST, OPTIONS` (no SSE stream)
  - `OPTIONS /mcp` and `OPTIONS /.well-known/*` → 204 with CORS headers
  - `DELETE /mcp` → 204 (no session state to terminate)
  - Permissive CORS on `/mcp`, discovery, `/register`, `/oauth/token`

## 0.7.0

### Minor Changes

- [#11](https://github.com/zykeco/sync/pull/11) [`0cdd86c`](https://github.com/zykeco/sync/commit/0cdd86cc1ba51e8cfa1e1a6a09d8c1a33857bb0c) Thanks [@ps73](https://github.com/ps73)! - feat(mcp): add OAuth 2.1 authorization_code + PKCE flow

  Adds full support for connecting interactive MCP clients (Claude.ai web,
  Claude Desktop "Custom Connectors") to the sync server's MCP endpoint:
  - Dynamic Client Registration (RFC 7591) at `POST /mcp/register`
  - Authorization endpoint with consent screen at `GET/POST /mcp/authorize`
  - PKCE S256 verification on `/mcp/oauth/token` with `grant_type=authorization_code`
  - Discovery metadata at root-level `.well-known` paths (RFC 8414 + RFC 9728)
  - `WWW-Authenticate: Bearer ... resource_metadata=...` header on 401 responses

  The existing `client_credentials` grant continues to work for headless
  agents. Client registrations are kept in-memory; restart the server and
  re-add the connector if needed.

## 0.6.0

### Minor Changes

- [`330fc5b`](https://github.com/zykeco/sync/commit/330fc5b76c451468ad40c1da208c2b4cfd3f40cd) Thanks [@ps73](https://github.com/ps73)! - Add MCP (Model Context Protocol) integration to the sync server. New `/mcp` endpoint exposes read-only tools over JSON-RPC for the eight synced namespaces, with timezone-aware and human-readable transforms applied at read time:
  - `heart_rate_minute` rows gain `minuteStartTz`
  - `daily_stress_burden` rows gain `peakScoreTz`
  - `sleep_sessions` payloads gain `sleepOnsetTz`, `wakeTimeTz`, cycle `startTz` / `endTz`, plus `wasoR`, `restorativeSleepR`, `sleepDeficitR` as `hh:mm:ss`
  - `daily_metrics` / `weekly_metrics` rows gain a `valueType` annotation inferred from the metric key (e.g. `sleep_optimum_s` → `seconds`)

  Authentication uses OAuth 2.0 `client_credentials` (`POST /mcp/oauth/token`): the configured `MCP_CLIENT_ID` plus the existing `READ_SECRET` mint a short-lived bearer token, signed with `MCP_TOKEN_SECRET` (HMAC-SHA256, opaque, stateless). New env vars: `MCP_CLIENT_ID`, `MCP_TOKEN_SECRET`, `MCP_TOKEN_TTL_SECONDS` (default 3600), `MCP_ENABLED` (default `true`).

## 0.5.0

### Minor Changes

- [`9cc1917`](https://github.com/zykeco/sync/commit/9cc19171501819de4a2be582ccf2137987c8fe68) Thanks [@ps73](https://github.com/ps73)! - Add sync support for five new namespaces: `user-timezones`, `user-profile`, `daily-stress-burden`, `heart-rate-minute`, and `hr-zone-history`. Each ships TypeBox wire schemas, a server-core `Store` interface, a libsql-backed store, `POST /batch` + `POST /delete` routes, and is included in `/wipe`. The `WipeAck.wiped` payload and `WipeResult` now include the five new counters.

### Patch Changes

- Updated dependencies [[`9cc1917`](https://github.com/zykeco/sync/commit/9cc19171501819de4a2be582ccf2137987c8fe68)]:
  - @zykeco/sync-protocol@0.5.0
  - @zykeco/server-core@0.5.0

## 0.4.0

### Minor Changes

- [`40e767d`](https://github.com/zykeco/sync/commit/40e767d14ac1abda410a28907b4d1c8fbde45d43) Thanks [@ps73](https://github.com/ps73)! - Publish `@zykeco/sync-server` to npm and add a migrate CLI.
  - Flip `private` → public, set `publishConfig.access: public`, populate `files` to include `dist/` and `drizzle/`.
  - New `zyke-sync-migrate` bin — loads `dotenv`, opens libsql, runs all drizzle migrations, exits. Doesn't require READ/WRITE secrets.
  - Cross-package deps now use semver (`@zykeco/sync-protocol@^0.3.0`, `@zykeco/server-core@^0.3.0`).
  - Engines pinned to `node >= 24` and `npm >= 11`.
  - Removed from changeset `ignore`, so future changesets bump it like the other packages.

  Pairs with the new `apps/self-host/` directory, which installs this package and uses `zyke-sync-migrate` for first-run setup and upgrades.

- [`a2e5581`](https://github.com/zykeco/sync/commit/a2e5581121425de183fec534402755617e63e22e) Thanks [@ps73](https://github.com/ps73)! - Ship `zyke-sync-startup` and `zyke-sync-upgrade` as bins alongside `zyke-sync-migrate`.
  - `zyke-sync-startup` — runs `npm install` in cwd, generates/updates `.env` (`PORT`, `DATABASE_URL`, crypto-random `READ_SECRET`/`WRITE_SECRET`, mode `0600`), creates the libsql data dir if `DATABASE_URL` is `file:`, then invokes `zyke-sync-migrate`.
  - `zyke-sync-upgrade` — parses `--to <version>` / `--to=<version>` / no arg (defaults to `latest`), runs `npm install @zykeco/sync-server@<target>`, then invokes `zyke-sync-migrate`.

  `apps/self-host/` is now a minimal template: its `scripts.startup` and `scripts.upgrade` are pass-throughs to the bins.

### Patch Changes

- Updated dependencies [[`94abda5`](https://github.com/zykeco/sync/commit/94abda5e73320b0fb8087847439c4f7e72304e9c)]:
  - @zykeco/sync-protocol@0.4.0
  - @zykeco/server-core@0.4.0
