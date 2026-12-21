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
with the change feed installed (`CHANGE_FEED_MIGRATION` from `@zykeco/server-core`; a store of feed
version 1 upgraded with `CHANGE_FEED_UPGRADE_V2` before any change feed read or webhook dispatch,
which read its `metric_key`) and the read indexes of the typed lists (`DATA_API_INDEXES`, idempotent
`CREATE INDEX IF NOT EXISTS` statements):
run both in the server's migrations before mounting the routes. Without the indexes every page sorts
its whole collection.

Every request reads in one `batch(..., 'read')`: the score visibility, the rows it filters and the
cursor state always come from one snapshot. Cursors are bound to the store epoch and to the Ready
Score visibility, and answer `410 cursor_expired` once either changes.

`scope` is `'data:read'` for every `/v1/data/*` endpoint and `null` for `/v1/whoami` (any valid
credential). `/v1/openapi.json` needs none. `gates` run after authorization and before every data
handler.

## MCP reads

`createMcpReader(client, options)` holds the reads behind the MCP tools of both servers, in the
shapes those tools answer with (rows as `{ id, ...payload }`, sleep sessions nested, a numeric heart
rate cursor, inclusive ranges, at most 500 rows). The servers keep the tool names, schemas and
descriptions and call it for every read: one read transaction per call with the profile and the
timezone history, the Load metric key aliases, the Daily Log narrowing and a hidden Ready Score
filtered in SQL. It needs only the `records` table, not the change feed. `options` carries the
answers the two servers gave differently before they shared it: `canonicalLoadKeys`,
`zoneBeforeHistory` and `valueType`.

Every read answers an `McpRead`: the `result` and the `preferences` read in the same transaction.
A server filters, attaches and renders its preference guidance from those preferences rather than
reading them again, so a profile written between two reads cannot leave the rows under one score
mode and the guidance under another. `isMcpRead(value)` tells such an answer from a plain one.

## Endpoints

| Endpoint                                                                                | Notes                                                                      |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `GET /v1/data/collections`                                                              | collections with record counts                                             |
| `GET /v1/data/daily-metrics`, `weekly-metrics`                                          | `from`, `to` (ISO dates, inclusive), `metric` (repeatable)                 |
| `GET /v1/data/sleep-sessions`, `/{id}`                                                  | `from`, `to` (ISO dates)                                                   |
| `GET /v1/data/activities`, `/{id}`                                                      | `from`, `to` (instants); heart rate samples only on `/{id}`                |
| `GET /v1/data/heart-rate`                                                               | `from`, `to` required (instants, at most 7 days), `deviceId`               |
| `GET /v1/data/spo2-readings`                                                            | `from`, `to` (instants), `deviceId`, `source` (`automatic` or `on_demand`) |
| `GET /v1/data/stress-burden`, `hr-zones`                                                | ISO date ranges                                                            |
| `GET /v1/data/log-entries`                                                              | `from`, `to`, `definition`, `include=definitions`                          |
| `GET /v1/data/body-state-events`, `vo2max-calibrations`, `instant-metrics`, `timezones` | instant ranges; `kind` on instant metrics                                  |
| `GET /v1/data/assessments`, `assessment-metrics`                                        | `from`, `to` on `weekStartIsoDate` (ISO dates); `metric` on metrics        |
| `GET /v1/data/profile`, `preferences`                                                   | singletons (`data: null` without a profile)                                |
| `GET /v1/data/records/{collection}`, `/{id}`                                            | raw, experimental; up to 8 `filter=key:op:value`                           |
| `GET /v1/data/changes`                                                                  | the change feed: `cursor`, `collections`, `include=records`                |

Instants are UTC milliseconds or ISO 8601 date-times with a zone, as `[from, to)`. Lists are
newest first (`order=asc` reverses), `limit` 1 to 1000 (default 100), and continue with the opaque
`nextCursor`. A cursor from before a wipe, or a feed cursor below the prune watermark, answers
`410 cursor_expired`: read again without a cursor.

Errors are `{ code, message, details? }` with the HTTP status.

`assessment-metrics` answers every metric row as stored. Snapshots and metrics sync as separate
collections, so a recompute of a week can land its snapshot before its metrics. A metric row
belongs to a snapshot only when both have the same `weekStartIsoDate` and the same
`computedAtUtc`; leave out rows with a missing or different `computedAtUtc`
(`metricBelongsToSnapshot` of `@zykeco/sync-protocol` applies the rule). The MCP read
`listAssessments` nests only the rows that pass it, through the same helper. Its nested rows leave
out `anchors` and `source` unless `includeReferences` is set, `metric` limits them to the given
keys, and a page holds at most 52 weeks with the metrics nested (200 without).

REST and MCP answer the payload as stored, on purpose: payloads are open, so a field a newer app
adds reaches clients without a release. They only parse `anchors` to an object or null (the
protocol's `parseAssessmentAnchors`) and present `calibrating` as a boolean. A client that wants
every field narrowed to its documented type reads rows through `readAssessmentSnapshot` and
`readAssessmentMetric`.

## Webhooks

The webhook core: Standard Webhooks signing, the events and a delivery engine over a `WebhookStore`
the server implements (`createMemoryWebhookStore()` is the reference implementation of its contract).
Webhooks are a Zyke Cloud feature: the self-hosted `@zykeco/sync-server` does not mount them.

Every delivery is queued and sent by the server's delivery worker (`tick`, `deliverDue`), never inside
an API request: the server decides how much outgoing traffic it sends and when.

```ts
import { createSendGate, createWebhookEngine, initialCursor } from '@zykeco/data-api';

const gate = createSendGate(); // one per owner, for as long as the process runs
const engine = createWebhookEngine({
  store, // the owner's WebhookStore: endpoints, cursors, deliveries
  openRecords: () => db.$client, // the owner's records store
  // Required. For endpoints a user configures, a transport that enforces the target policy on the
  // connection it opens: resolve the host, refuse private and loopback addresses, connect to the
  // checked address (a pinned lookup), so DNS cannot change between check and connect. A
  // self-hosted server delivering into its own network passes the global fetch.
  fetch: guardedFetch,
  gate,
});
setInterval(() => void engine.tick(), 2000); // dispatch, then send what is due; single-flight

// Every write that may make a prepared send wrong runs in the gate's exclusive section: a wipe
// purge, every endpoint change, every sync write to `user_profile` (it may hide the Ready Score)
// and turning `hold` on. They wait for an attempt in flight, and no attempt sends before they commit.
await gate.exclusive(() => store.purgeForWipe({ wipeId, deliveries: wipedDeliveries }));
await gate.exclusive(() => pushRecords('user_profile', rows));
```

An attempt checks the delivery, the endpoint and the score visibility a last time inside the gate,
right before the send, with the visibility read last. Inside the gate it awaits only `hold` and the
request, both bounded by the engine timeout, and the store reads and the attempt-result write, which
the engine does not bound: give the `WebhookStore` and records clients their own database deadlines
(query and lock timeouts), as they bound how long a purge may wait. `validateTarget` (an optional pre-check, a
refusal is a failed attempt) runs before the gate and `onEndpointDisabled` after it, both bounded
too, so a stalled callback never blocks a purge. `validateTarget` cannot bind its answer to the
connection the transport opens, so it never replaces a guarded `fetch`.

- **The change feed is the outbox.** `dispatch` reads each enabled endpoint's changes since its
  cursor and, in one `commitDispatch` (a compare-and-swap on the endpoint's revision and cursor),
  inserts the deliveries and moves the cursor. A new endpoint starts at the store's head
  (`initialCursor`).
- **Events**: `records.changed` (one per collection and dispatch, at most 500 ids, the range as
  `/v1/data/changes` cursors; records only for `includeRecords`, at most 100), `data.wiped`
  (`buildDataWipedDelivery`, queued by the server's wipe purge), `data.resync_required` (the score
  visibility changed, deletions were pruned while the endpoint was behind, or the store was reset
  without a purge) and `webhook.test`.
- **Attempts**: at once, then after 5 s, 5 min, 30 min, 2 h, 5 h, 10 h and 10 h; 2xx is success,
  redirects are not followed, 10 s timeout, 4 KiB of the response kept. A delivery is sent only under
  the endpoint revision and store epoch it was built for. An endpoint failing for 5 days is disabled.
- **Signing**: `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,…`, two while a rotated
  secret is valid). Receivers verify with any Standard Webhooks library or `verifyWebhook()`. A secret
  without `whsec_` is keyed by its UTF-8 bytes (the libraries' raw format).

### Management routes (`/v1/webhooks`)

```ts
import { createWebhookRoutes } from '@zykeco/data-api';

app.route(
  '/',
  createWebhookRoutes({
    authorize, // the same as for the data routes
    open: (c, principal) => ({ store, engine, management }), // the owner's webhook state
    validateUrl, // Zyke Cloud: HTTPS only and the SSRF guard; throw to refuse
    maxEndpoints: 10, // Zyke Cloud; unset: unlimited
    gates, // e.g. 423 data_deleting on a retry while a wipe is fenced
  }),
);
```

| Endpoint                                               | Scope            |                                                                             |
| ------------------------------------------------------ | ---------------- | --------------------------------------------------------------------------- |
| `GET /v1/webhooks`, `GET /v1/webhooks/{id}`            | `webhooks:read`  | never a secret                                                              |
| `POST /v1/webhooks`                                    | `webhooks:write` | answers the secret once                                                     |
| `PATCH`, `DELETE /v1/webhooks/{id}`                    | `webhooks:write` |                                                                             |
| `POST /v1/webhooks/{id}/rotate-secret`                 | `webhooks:write` | both signatures for 24 hours                                                |
| `POST /v1/webhooks/{id}/test`                          | `webhooks:write` | `202`, queued for one attempt, also to a disabled endpoint (its retry too)  |
| `GET /v1/webhooks/{id}/deliveries`                     | `webhooks:read`  | bodies and excerpts only with `data:read`, none naming a hidden Ready Score |
| `POST /v1/webhooks/{id}/deliveries/{deliveryId}/retry` | `webhooks:write` | `410 delivery_expired` once it can no longer be sent                        |

- **Health data needs `data:read` too**: creating an endpoint with `includeRecords`, changing the URL,
  collections, events or `includeRecords` of one, or re-enabling it. The check runs on the endpoint as
  it would be after the change. Retrying a `records.changed` delivery (records or only ids) needs
  data scopes covering its `groups`; `groups: null` (a row of no group) needs `data:read`, and such a
  body is shown only while the user shares everything.
- **Without a `management` store** (self-hosted: endpoints come from the environment) create,
  `PATCH`, `DELETE` and rotate answer `405 managed_by_environment`; reads, test and retry work.
- **A configuration change** (URL, `includeRecords`, collections, events) raises the endpoint's
  revision. In the same transaction the queued `records.changed` deliveries of the old revision are
  cancelled with their bodies, and the cursor moves back so their range is sent again under the new
  configuration (at least once: other collections of that range may arrive twice). Queued
  `data.wiped` and `data.resync_required` move to the new revision while still subscribed. See
  `WebhookManagementStore.replaceEndpoint`.
- Every endpoint change runs in the owner's send gate, so `open` must answer the owner's long-lived
  engine (the one its dispatcher ticks). Attempts to one endpoint run one after another, whether a
  tick or a test starts them.
- Pass `openApiWebhooks: true` to `createDataRoutes` where these routes are mounted, so
  `/v1/openapi.json` lists them and the event bodies (its top-level `webhooks`).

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
  webhooks, // optional: captured transport, driven clock and tick (see ConformanceWebhooks)
  close,
}));
```

See `ConformanceHarness` for what each function does. With `webhooks`, the suite also runs the
webhook cases: the scope matrix, a URL-only change refused without `data:read`, a queued full-record
body never sent to a changed URL, signatures, score hiding, test and retry. `push` and `wipe` must
take the server's real path, including the send gate and the wipe purge. `test/harness.ts` is the reference harness.
