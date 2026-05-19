# @zykeco/sync-client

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

- Updated dependencies [[`d7f90e7`](https://github.com/zykeco/sync/commit/d7f90e7233ca5e02fc698a6839b454234ae87846), [`746e6d7`](https://github.com/zykeco/sync/commit/746e6d786ea1f2e72a4d6ba912cf6cc885e8bec8), [`06ff5bf`](https://github.com/zykeco/sync/commit/06ff5bf03982383f57a279a4c44823f24bcc746d)]:
  - @zykeco/sync-protocol@0.1.0
