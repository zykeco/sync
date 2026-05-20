---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
'@zykeco/sync-server': minor
---

Add sync support for five new namespaces: `user-timezones`, `user-profile`, `daily-stress-burden`, `heart-rate-minute`, and `hr-zone-history`. Each ships TypeBox wire schemas, a server-core `Store` interface, a libsql-backed store, `POST /batch` + `POST /delete` routes, and is included in `/wipe`. The `WipeAck.wiped` payload and `WipeResult` now include the five new counters.
