---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-server': minor
---

Share the collection list and add a change feed to the records store.

- `@zykeco/sync-protocol` exports `COLLECTIONS`, `Collection` and `isCollection`, now with all 14
  collections the apps push. The self-hosted server imports them, so it accepts `log_types`,
  `body_state_events` and `vo2max_calibrations` like the hosted backend.
- `@zykeco/server-core` exports the change feed DDL (`CHANGE_FEED_MIGRATION`, the wipe and prune
  statements): a per-store sequence stamped by triggers on every row a write really changed, plus
  tombstones for deleted rows and an epoch that a wipe renews. It is the base for the REST change
  feed and webhooks.
- `@zykeco/sync-server` migrates its store to the change feed (migration `0003`, existing rows are
  numbered in the order they arrived) and wipes without leaving tombstones.
