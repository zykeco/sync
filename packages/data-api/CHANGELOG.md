# @zykeco/data-api

## 0.17.0

### Minor Changes

- [#43](https://github.com/zykeco/sync/pull/43) [`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3) Thanks [@ps73](https://github.com/ps73)! - New package `@zykeco/data-api`: the REST data API both Zyke sync servers mount. It holds the read layer over the `records` table (typed resources, raw records, the change feed, timezone decoration, Load metric key aliases, score hiding in SQL), `createDataRoutes()` for `/v1/data/*`, `/v1/whoami` and `/v1/openapi.json`, the OpenAPI document generated from TypeBox schemas, and a framework-neutral conformance suite (`@zykeco/data-api/conformance`).

  `@zykeco/sync-protocol`: a hidden Ready Score now also withholds its baselines (`ready_score_7d`, `_30d`, `_90d`) and calculation marker; `isReadyScoreMetricKey()` is the shared rule. This fixes the MCP tools, which returned the baselines of a hidden score.

### Patch Changes

- [#45](https://github.com/zykeco/sync/pull/45) [`2718898`](https://github.com/zykeco/sync/commit/27188983d604c571496868805b307524d0abea89) Thanks [@ps73](https://github.com/ps73)! - The conformance suite now covers a legacy integer-id Ready Score row (withheld from lists and the change feed while the score is hidden, its deletion emitted, unlike a text-keyed score deletion). `DATA_API_INDEXES` is unchanged: heart rate minutes and activities keep reading through the indexes both servers ship.

- Updated dependencies [[`f7c2752`](https://github.com/zykeco/sync/commit/f7c2752db449fed3a10be8c2a1173abbd6e602b3)]:
  - @zykeco/sync-protocol@0.17.0
  - @zykeco/server-core@0.17.0
