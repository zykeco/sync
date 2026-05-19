---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
---

Add destructive `wipe` endpoint and `client.wipe()` method.

- New `POST /v1/sync/wipe` route. Requires write secret + `{ confirm: "wipe-all-data" }` in the body. Returns `{ wiped: { dailyMetrics, weeklyMetrics, sleepSessions }, serverNowMs }` (counts deleted per namespace).
- New `wipeAll()` method on each store interface.
- New `client.wipe({ url, secret })` method on the sync client. Shares the serialization queue with `sync()` and reuses the same handshake/auth probe.
- Exports `WipeRequest`, `WipeAck`, `WIPE_CONFIRM_TOKEN` from `@zykeco/sync-protocol`.
- Blobs are not touched — only the three sync namespaces.
