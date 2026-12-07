# @zykeco/data-api

The Zyke REST data API, shared by every Zyke sync server: Zyke Cloud and the self-hosted
[`@zykeco/sync-server`](../../apps/sync-server). Both servers mount this package, so they answer the
same requests with the same responses.

- **Read layer** over the `records` table: typed resources, raw records, the change feed, timezone
  decoration, the Load metric key aliases and score hiding (a hidden Ready Score never leaves any path).
- **Routes**: `createDataRoutes(deps)`, a Hono router with `/v1/data/*`, `/v1/whoami` and
  `/v1/openapi.json`.
- **OpenAPI**: `buildOpenApiDocument()`, generated from the TypeBox schemas.
- **Conformance suite**: `@zykeco/data-api/conformance`, run by each server against its real write path.

## Mounting

```ts
import { apiErrorResponse, createDataRoutes } from '@zykeco/data-api';

app.route(
  '/',
  createDataRoutes({
    server: 'self-hosted',
    authorize(c, scope) {
      const principal = lookUp(c.req.header('authorization'));
      if (!principal)
        return apiErrorResponse(401, 'unauthorized', 'a valid bearer token is required');
      if (scope !== null && !principal.scopes.includes(scope)) {
        return apiErrorResponse(403, 'insufficient_scope', `this endpoint needs ${scope}`);
      }
      return principal;
    },
    openStore: () => db.$client, // a @libsql/client Client
  }),
);
```

The store is any object with a libsql-style `batch(statements, 'read')`. It needs the `records` table
with the change feed installed (`CHANGE_FEED_MIGRATION` from `@zykeco/server-core`) and the read
indexes of the typed lists (`DATA_API_INDEXES`, idempotent `CREATE INDEX IF NOT EXISTS` statements):
run both in the server's migrations before mounting the routes. Without the indexes every page sorts
its whole collection.

Every request reads in one `batch(..., 'read')`: the score visibility, the rows it filters and the
cursor state always come from one snapshot. Cursors are bound to the store epoch and to the Ready
Score visibility, and answer `410 cursor_expired` once either changes.

`scope` is `'data:read'` for every `/v1/data/*` endpoint and `null` for `/v1/whoami` (any valid
credential). `/v1/openapi.json` needs none. `gates` run after authorization and before every data
handler.

## Endpoints

| Endpoint                                                                                | Notes                                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `GET /v1/data/collections`                                                              | collections with record counts                               |
| `GET /v1/data/daily-metrics`, `weekly-metrics`                                          | `from`, `to` (ISO dates, inclusive), `metric` (repeatable)   |
| `GET /v1/data/sleep-sessions`, `/{id}`                                                  | `from`, `to` (ISO dates)                                     |
| `GET /v1/data/activities`, `/{id}`                                                      | `from`, `to` (instants); heart rate samples only on `/{id}`  |
| `GET /v1/data/heart-rate`                                                               | `from`, `to` required (instants, at most 7 days), `deviceId` |
| `GET /v1/data/stress-burden`, `hr-zones`                                                | ISO date ranges                                              |
| `GET /v1/data/log-entries`                                                              | `from`, `to`, `definition`, `include=definitions`            |
| `GET /v1/data/body-state-events`, `vo2max-calibrations`, `instant-metrics`, `timezones` | instant ranges; `kind` on instant metrics                    |
| `GET /v1/data/profile`, `preferences`                                                   | singletons (`data: null` without a profile)                  |
| `GET /v1/data/records/{collection}`, `/{id}`                                            | raw, experimental; up to 8 `filter=key:op:value`             |
| `GET /v1/data/changes`                                                                  | the change feed: `cursor`, `collections`, `include=records`  |

Instants are UTC milliseconds or ISO 8601 date-times with a zone, as `[from, to)`. Lists are
newest first (`order=asc` reverses), `limit` 1 to 1000 (default 100), and continue with the opaque
`nextCursor`. A cursor from before a wipe, or a feed cursor below the prune watermark, answers
`410 cursor_expired`: read again without a cursor.

Errors are `{ code, message, details? }` with the HTTP status.

## Conformance

```ts
import { describe, it } from 'node:test'; // or Vitest
import { runDataApiConformance } from '@zykeco/data-api/conformance';

runDataApiConformance({ describe, it }, async () => ({
  request,
  token,
  push,
  remove,
  wipe,
  pruneTombstones,
  close,
}));
```

See `ConformanceHarness` for what each function does. `test/harness.ts` is the reference harness.
