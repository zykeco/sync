# Mobile sync migration — schemaless `records` store

The sync-server storage layer has been reworked to be **schemaless**. Every synced entity now
travels as a generic envelope and is stored in a single `records` table keyed by
`(collection, id)`; the domain shape lives entirely inside an opaque JSON `payload`. This means
**a change to a mobile SQL schema no longer requires a matching server change** — new/renamed/
removed fields just ride along in the payload.

Because there is a single user, there is **no data migration**: the server DB is dropped and
rebuilt empty. The mobile app must perform a **one-time full resync** (details below).

This document is the spec for updating the mobile sync client. It targets the schemaless
`records` rework (zyke-sync `0.11.0`); cut the client over once that server build is deployed.

---

## 1. New wire contract

### Endpoints

All per-entity endpoints are replaced by **one generic pair**, parameterized by collection:

```
POST /v1/sync/{collection}/batch     # upsert a batch of records
POST /v1/sync/{collection}/delete    # hard-delete records by id
POST /v1/sync/wipe                   # destructive: delete everything
```

Auth is unchanged: `Authorization: Bearer <write-secret>` on every call.

### The record envelope

Every row in a `batch` request is a `RecordEnvelope`:

```jsonc
{
  "id": 12345,             // integer — your existing local PK, sent as-is (see §2)
  "updatedAt": 1718000000000, // unix ms; drives last-write-wins
  "payloadVersion": 1,     // integer >= 1; bump when the payload shape changes
  "payload": { ... },      // the entire domain object (owned by the app)
  "attachment": { ... }    // optional; heavy secondary blob, or null/omitted — see §3
}
```

Only `id`, `updatedAt`, `payloadVersion` (and that `payload` is an object) are validated by the
server. **Everything inside `payload` / `attachment` is opaque to the server** — put whatever
the app needs there.

`batch` request body: `{ "rows": RecordEnvelope[] }` (max 500 per batch).
`delete` request body: `{ "ids": number[] }` (max 500 per batch).

### Responses

```jsonc
// batch  → { "stored":  [12345, ...], "serverNowMs": 1718000000000 }
// delete → { "deleted": [12345, ...], "serverNowMs": 1718000000000 }
// wipe   → { "deleted": 42,           "serverNowMs": 1718000000000 }
```

> Note the wipe response changed: it is now a single total `deleted` count, **not** the old
> per-namespace `wiped` object.

**`stored` / `deleted` reflect what actually changed — not an echo of your input.**
`stored` contains only the ids the server actually persisted: a row whose `updatedAt` is **not**
newer than the stored copy is skipped by last-write-wins and **will be absent** from `stored`.
Likewise `delete` returns only ids that actually existed. This is expected — do **not** treat a
missing id as a failure. (If you advance a sync cursor, advance it on a 2xx response, not on
per-id presence in `stored`.)

### Collections (9)

Use these exact collection names in the path:

```
daily_metrics   weekly_metrics   sleep_sessions   user_timezones   user_profile
daily_stress_burden   heart_rate_minute   hr_zone_history   activities
```

Posting to any other collection returns **404**. `user_profile` is a singleton — always use
`id = 1`.

---

## 2. Ids

Record ids are integers — send the app's existing local PK as-is. The id only needs to be
unique **within** a collection (the server keys on `(collection, id)`), and it must be
**stable** for a given logical record across syncs, since last-write-wins matches on
`(collection, id)`.

---

## 3. Activities: heart-rate moves into `attachment`

The separate `activity_heart_rate` / `activityHeartRate` sync path is **removed**. An activity
is now a single record. Put the heavy heart-rate sample stream into `attachment` and everything
else into `payload`:

```jsonc
// POST /v1/sync/activities/batch
{
  "rows": [
    {
      "id": 700,
      "updatedAt": 1718000000000,
      "payloadVersion": 1,
      "payload": {
        "type": "run",
        "source": "watch",
        "startedAtUtc": 1718000000000,
        "endedAtUtc": 1718003600000,
        "avgBpm": 145 /* ...summary fields... */,
      },
      "attachment": {
        "heartRate": [
          /* the full per-sample series */
        ],
      },
    },
  ],
}
```

Why the split: server-side "list activities" reads never load the `attachment` column, so large
HR series don't slow down list views; "get one activity" returns it. For all non-activity
collections, omit `attachment` (or send `null`).

---

## 4. Always push the full payload (no deltas)

The server replaces the whole record on upsert (guarded by last-write-wins on `updatedAt`).
There is **no field-level merge**. On any change to an entity, send its **complete** current
`payload` (and `attachment`, if any) — never a partial diff. Sending `attachment: null`
clears a previously stored attachment.

---

## 5. One-time full resync (cursor reset)

The server database has been dropped and rebuilt empty. On first run against the new server,
the app must:

1. **Clear all stored sync state** — every "last synced" cursor / watermark / high-water mark,
   any per-entity server-ack bookkeeping, and any "already uploaded" flags. The app must treat
   the server as having **none** of its data.
2. **Re-push the entire local dataset** once, across all 9 collections, using the new envelope
   format.
3. After that initial full upload, resume normal incremental sync.

If cursors are not reset, the app will assume the server already has data it does not, and the
server will be permanently missing those records.

---

## 6. Quick checklist

- [ ] Swap per-entity endpoints for `POST /v1/sync/{collection}/batch` and `/delete`.
- [ ] Wrap every entity as a `RecordEnvelope` (`id`, `updatedAt`, `payloadVersion`, `payload`,
      optional `attachment`).
- [ ] Send the local integer PK as `id` (stable per `(collection, id)` across syncs).
- [ ] Fold activity heart-rate into `activities` records as `attachment`; drop the
      `activity_heart_rate` sync path.
- [ ] Always send the full payload, never deltas.
- [ ] Handle the new wipe response shape (`{ deleted: number }`).
- [ ] On first run: clear all sync cursors and re-push everything once.
