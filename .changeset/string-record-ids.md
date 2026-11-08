---
'@zykeco/sync-protocol': minor
'@zykeco/server-core': minor
'@zykeco/sync-client': minor
'@zykeco/sync-server': minor
---

Record ids can be strings. `RecordId` is now a non-negative integer or a string of 1–128 characters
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
