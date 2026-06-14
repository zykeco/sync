---
'@zykeco/sync-server': minor
---

Cascade `activity_heart_rate` deletion when deleting activities. `deleteBatch` now removes each activity's HR series alongside the activity, so the already-synced per-activity samples are no longer orphaned server-side (there is no FK cascade, and the client can't tombstone HR rows individually).
