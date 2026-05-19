# @zykeco/sync-client

Tiny, dependency-light TypeScript client for pushing time-series health data to a [Zyke sync server](https://github.com/zykeco/zyke-sync). Built on the standard `fetch` API — works in Node 20+, modern browsers, React Native (with a `fetch` polyfill), Bun, Deno, and edge runtimes.

- **Pure ESM**, fully typed
- **No runtime dependencies** apart from `@zykeco/sync-protocol` (TypeBox schemas)
- **One method**: `client.sync({ url, secret, data?, deletions? })`
- Handshake + auth are **short-circuited** between calls when nothing changed
- Concurrent `sync()` calls are **serialized** automatically
- Deletions run first; per-namespace requests within each phase fan out **in parallel**

## Install

```bash
npm install @zykeco/sync-client @sinclair/typebox
```

`@sinclair/typebox` is a peer dependency so you can keep a single copy in your bundle.

## Quick start

```ts
import { createSyncClient, SyncClientError } from '@zykeco/sync-client';

const client = createSyncClient();

try {
  const result = await client.sync({
    url: 'https://sync.example.com',
    secret: process.env.SYNC_SECRET!,
    data: {
      dailyMetrics: [
        {
          id: 172,
          isoDate: '2026-05-18',
          metricKey: 'steps',
          value: 8421,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
    },
    // Hard-delete by id, runs before upserts. Missing ids are silent successes.
    deletions: {
      dailyMetrics: [171, 178],
    },
  });

  console.log(result.stored.dailyMetrics); // [172]
  console.log(result.deleted.dailyMetrics); // [171, 178]
  console.log(result.serverNowMs); // server clock at ack time
} catch (err) {
  if (err instanceof SyncClientError) {
    console.error(err.code, err.namespace, err.status, err.message);
  } else {
    throw err;
  }
}
```

## API

### `createSyncClient(options?): SyncClient`

Returns a stateful client. Reuse the same instance across calls — it remembers the last verified `url` and `secret` and skips the handshake/auth round-trips when they haven't changed.

| Option  | Type           | Default            | Description                                                            |
| ------- | -------------- | ------------------ | ---------------------------------------------------------------------- |
| `fetch` | `FetchAdapter` | `globalThis.fetch` | Inject a custom `fetch` (testing, retries, telemetry, proxying, etc.). |

### `client.sync(options): Promise<PushResult>`

| Option       | Type                                 | Required | Description                                                                                                   |
| ------------ | ------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------- |
| `url`        | `string`                             | no\*     | Base URL of the sync server. Trailing slashes are normalized away. Optional when set via `setDefaultOptions`. |
| `secret`     | `string`                             | no\*     | Write-secret configured on the sync server. Optional when set via `setDefaultOptions`.                        |
| `data`       | `SyncData`                           | no       | One or more namespaces to upsert (see below).                                                                 |
| `deletions`  | `SyncDeletions`                      | no       | Per-namespace ids to hard-delete. Runs before upserts. Missing ids are silent successes.                      |
| `onProgress` | `(event: SyncProgressEvent) => void` | no       | Receives lifecycle events: `verifying`, `authenticating`, `deleting`, `deleted`, `pushing`, `pushed`, `done`. |

`token` is reserved for a future SaaS auth flow and currently rejected.

#### `SyncData`

```ts
interface SyncData {
  dailyMetrics?: DailyMetricWrite[];
  weeklyMetrics?: WeeklyMetricWrite[];
  sleepSessions?: SleepSessionWrite[];
}
```

Types are re-exported from `@zykeco/sync-protocol`. Empty arrays (or omitted keys) are skipped — no network call is made for that namespace.

#### Sleep sessions: envelope + payload

`sleep_sessions` uses a **schemaless envelope** on the server. Only sync metadata is typed on the wire; the domain shape lives inside `payload`, so the mobile app can evolve fields without a server release.

```ts
interface SleepSessionWrite {
  id: number; // client-generated integer id
  isoDate: string; // YYYY-MM-DD
  updatedAt: number; // epoch ms, used as last-write-wins clock
  payloadVersion: number; // starts at 1
  payload: Record<string, unknown>; // owned by the client
}
```

Use the `makeSleepSessionWrite()` helper from `@zykeco/sync-protocol` to keep types tight on the client while the wire stays permissive:

```ts
import { makeSleepSessionWrite } from '@zykeco/sync-protocol';

await client.sync({
  url,
  secret,
  data: {
    sleepSessions: [
      makeSleepSessionWrite({
        id: 41,
        isoDate: '2026-05-17',
        updatedAt: Date.now(),
        payload: {
          type: 'night',
          sleepOnsetS: 1747459200,
          wakeTimeS: 1747488000,
          totalInBedS: 28800,
          totalSleepS: 25200,
          wasoS: 600,
          sleepEfficiency: 0.91,
          // …rest of SleepSessionPayloadV1
        },
      }),
    ],
  },
});
```

The server applies **last-write-wins**: an incoming row with `updatedAt <= stored.updatedAt` is silently ignored.

Hard-delete via the top-level `deletions.sleepSessions: number[]` field on `sync()`.

#### `SyncDeletions`

```ts
interface SyncDeletions {
  dailyMetrics?: number[];
  weeklyMetrics?: number[];
  sleepSessions?: number[];
}
```

Per-namespace ids to hard-delete. Deletions are sent **before** upserts and are silently idempotent — deleting a non-existent id is not an error.

#### `PushResult`

```ts
interface PushResult {
  stored: {
    dailyMetrics: number[];
    weeklyMetrics: number[];
    sleepSessions: number[];
  };
  deleted: {
    dailyMetrics: number[];
    weeklyMetrics: number[];
    sleepSessions: number[];
  };
  serverNowMs: number;
}
```

`stored[namespace]` and `deleted[namespace]` are the **ids** the server accepted (idempotent — duplicates are deduped).

### `client.setDefaultOptions(options): Promise<void>`

Pin defaults for `url` (and optionally `secret`/`token`/`onProgress`) so subsequent `sync()` / `wipe()` calls can omit them. Validates the inputs immediately by running the full handshake (`GET /v1/health` + credential probe) — throws `SyncClientError` if either fails, and only commits the defaults on success.

| Option       | Type                                 | Required | Description                                               |
| ------------ | ------------------------------------ | -------- | --------------------------------------------------------- |
| `url`        | `string`                             | yes      | Base URL of the sync server.                              |
| `secret`     | `string`                             | yes\*    | Write-secret. `token` is reserved and currently rejected. |
| `token`      | `string`                             | no       | Reserved for a future SaaS auth flow.                     |
| `onProgress` | `(event: SyncProgressEvent) => void` | no       | Default progress callback for subsequent calls.           |

\* `secret` is effectively required today; `token`-only auth is reserved.

Call-site options on `sync()` / `wipe()` override the pinned defaults.

`client.defaults` exposes `{ url: string | null }` (credentials are intentionally not exposed).

```ts
const client = createSyncClient();
await client.setDefaultOptions({
  url: 'https://sync.example.com',
  secret: process.env.SYNC_SECRET!,
});

// url + secret now implicit
await client.sync({ data: { dailyMetrics: [...] } });
await client.wipe();
```

### `client.wipe(options): Promise<WipeResult>`

**Destructive.** Deletes every row in `dailyMetrics`, `weeklyMetrics`, and `sleepSessions` on the server. Requires the write secret. The client sends the protocol-defined confirmation token (`"wipe-all-data"`) in the body so that accidental requests via curl/fetch are rejected by the server.

| Option       | Type                                 | Required | Description                            |
| ------------ | ------------------------------------ | -------- | -------------------------------------- |
| `url`        | `string`                             | yes      | Base URL of the sync server.           |
| `secret`     | `string`                             | yes      | Write-secret configured on the server. |
| `onProgress` | `(event: SyncProgressEvent) => void` | no       | Emits `wiping` / `wiped` phases.       |

```ts
const { wiped, serverNowMs } = await client.wipe({
  url: 'https://sync.example.com',
  secret: process.env.SYNC_SECRET!,
});
// wiped === { dailyMetrics: 2, weeklyMetrics: 1, sleepSessions: 3 }
```

`client.sync()` and `client.wipe()` share the same serialization queue, so a wipe issued while a sync is in flight waits for the sync to settle (and vice versa).

### `client.state`

Readonly snapshot: `'idle' | 'verifying' | 'authenticating' | 'syncing' | 'ready' | 'error'`. Useful for UI indicators.

### `SyncClientError`

Thrown for every failure mode. Inspect `error.code`:

| Code                 | Meaning                                                                  |
| -------------------- | ------------------------------------------------------------------------ |
| `server_unreachable` | `GET /v1/health` didn't return `{ ok: true }`. URL wrong or server down. |
| `unauthorized`       | Missing/invalid `secret`, or HTTP 401.                                   |
| `bad_request`        | HTTP 400 — payload rejected by the server.                               |
| `server_error`       | HTTP 5xx.                                                                |
| `fetch_failed`       | Network/transport failure or response schema mismatch.                   |
| `aborted`            | Request was aborted.                                                     |

Extra fields where applicable: `status` (HTTP code), `namespace` (which batch failed), `cause` (original error).

## Behaviour details

### Handshake short-circuit

The first call to `sync()` for a new `url` does `GET /v1/health`; the first call with a new `secret` does an auth probe (an empty `POST /v1/sync/daily-metrics/batch` with `{ rows: [] }` — the server short-circuits, no rows written). Subsequent calls with the same `url` + `secret` skip both and go straight to pushing. Switching either resets and re-handshakes.

### Concurrency

Calls to `sync()` are serialized inside the client — if you fire two at once, the second waits for the first to settle (success or failure). A prior failure does not block subsequent calls.

### Two-phase request flow

Within one `sync()` call:

1. **Deletions phase** — one `POST /v1/sync/{ns}/delete` per non-empty namespace, fanned out via `Promise.allSettled`. If any namespace fails, the others still complete; the thrown `SyncClientError` lists the affected namespaces. If any failed, the upsert phase is skipped.
2. **Upserts phase** — one `POST /v1/sync/{ns}/batch` per non-empty namespace, again fanned out via `Promise.allSettled` with the same failure semantics.

Namespaces with empty/omitted arrays are skipped — no network call is made for them.

### Custom fetch

The `fetch` adapter has the standard signature `(input, init) => Promise<Response>`. Use it to add retries, request signing, logging, or to plug in `undici` / `node-fetch` on older runtimes.

```ts
const client = createSyncClient({
  fetch: async (input, init) => {
    const res = await fetch(input, init);
    if (!res.ok) console.warn('sync request failed', res.status);
    return res;
  },
});
```

## Compatibility

| Runtime         | Status                                                      |
| --------------- | ----------------------------------------------------------- |
| Node ≥ 20       | ✅ Built-in `fetch`.                                        |
| Bun / Deno      | ✅                                                          |
| Modern browsers | ✅ Same-origin, or CORS-enabled sync server.                |
| React Native    | ✅ With a fetch implementation that supports `AbortSignal`. |
| Edge / Workers  | ✅                                                          |

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE).
