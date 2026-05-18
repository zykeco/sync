# @zykeco/sync-client

Tiny, dependency-light TypeScript client for pushing time-series health data to a [Zyke sync server](https://github.com/zykeco/zyke-sync). Built on the standard `fetch` API — works in Node 20+, modern browsers, React Native (with a `fetch` polyfill), Bun, Deno, and edge runtimes.

- **Pure ESM**, fully typed
- **No runtime dependencies** apart from `@zykeco/sync-protocol` (TypeBox schemas)
- **One method**: `client.sync({ url, secret, data })`
- Handshake + auth are **short-circuited** between calls when nothing changed
- Concurrent `sync()` calls are **serialized** automatically
- Per-namespace pushes run **in parallel** under the hood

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
          id: 'dm_2026-05-18',
          date: '2026-05-18',
          steps: 8421,
          updatedAtMs: Date.now(),
        },
      ],
    },
  });

  console.log(result.written); // { dailyMetrics: 1, weeklyMetrics: 0, sleepSessions: 0 }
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

| Option       | Type                                 | Required | Description                                                                            |
| ------------ | ------------------------------------ | -------- | -------------------------------------------------------------------------------------- |
| `url`        | `string`                             | yes      | Base URL of the sync server. Trailing slashes are normalized away.                     |
| `secret`     | `string`                             | yes      | Write-secret configured on the sync server.                                            |
| `data`       | `SyncData`                           | yes      | One or more namespaces to push (see below).                                            |
| `onProgress` | `(event: SyncProgressEvent) => void` | no       | Receives lifecycle events: `verifying`, `authenticating`, `pushing`, `pushed`, `done`. |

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
  id: string; // client-generated stable id (CUID/UUID)
  isoDate: string; // YYYY-MM-DD
  updatedAtMs: number; // last-write-wins clock
  deletedAtMs?: number | null; // tombstone — null/omitted = live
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
        id: 'ss_2026-05-17_night',
        isoDate: '2026-05-17',
        updatedAtMs: Date.now(),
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

Soft-delete by sending the same `id` again with `deletedAtMs` set — peers see the tombstone on the next delta-sync.

The server applies **last-write-wins**: an incoming row with `updatedAtMs <= stored.updatedAtMs` is silently ignored.

#### `PushResult`

```ts
interface PushResult {
  written: {
    dailyMetrics: number;
    weeklyMetrics: number;
    sleepSessions: number;
  };
  serverNowMs: number;
}
```

`written[namespace]` is the count the server accepted (idempotent — duplicate ids are deduped on the server side).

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

The first call to `sync()` for a new `url` does `GET /v1/health`; the first call with a new `secret` does an auth probe. Subsequent calls with the same `url` + `secret` skip both and go straight to pushing. Switching either resets and re-handshakes.

### Concurrency

Calls to `sync()` are serialized inside the client — if you fire two at once, the second waits for the first to settle (success or failure). A prior failure does not block subsequent calls.

### Parallelism inside one sync

When multiple namespaces are present, they are pushed concurrently via `Promise.allSettled`. If any namespace fails, the others still complete, and the thrown `SyncClientError` lists the affected namespaces.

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
