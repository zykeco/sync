---
'@zykeco/sync-protocol': patch
---

Add optional `disturbances` field to the sleep session payload (`SleepSessionPayloadV1`) plus the `SleepDisturbance` schema. Disturbances are bridged micro-awakenings recorded as a separate, overlapping layer alongside `cycles`. The field is optional for backward compatibility; the sync server stores it transparently in the opaque payload blob (no server change).
