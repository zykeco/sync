# @zykeco/sync-server

Self-hosted sync server for the Zyke mobile app. A small [Hono](https://hono.dev) HTTP service backed by [libsql](https://github.com/tursodatabase/libsql) and [Drizzle ORM](https://orm.drizzle.team), validated end-to-end with [TypeBox](https://github.com/sinclairzx81/typebox) schemas from [`@zykeco/sync-protocol`](https://www.npmjs.com/package/@zykeco/sync-protocol).

- **Single-tenant, secret-gated.** One server per deployment; two bearer secrets (`READ_SECRET`, `WRITE_SECRET`), plus optional read-only `API_KEYS`.
- **Sync writes from the app, reads for everyone else.** The app pushes and deletes over `/v1/sync`; your data is readable over the [REST data API](#rest-data-api) (`/v1/data`) and the [MCP server](#mcp-server).
- **Schemaless records.** Every collection is stored as a JSON `payload`, so the mobile app evolves the shape without a server release.
- **Three CLI bins.** `zyke-sync-startup`, `zyke-sync-upgrade`, and `zyke-sync-migrate` cover first-run setup, version bumps, and ad-hoc migrations.

Requires **Node ≥ 24** and **npm ≥ 11**.

## Install

```bash
npm install @zykeco/sync-server
```

For a deployment-ready starter that already wires up `startup` / `start` / `upgrade`, see the [`@zykeco/sync-self-host`](https://github.com/zykeco/sync/tree/main/apps/self-host) template — copy it onto your server and you're done.

## Quick start (manual)

```bash
# 1. Create a project directory with @zykeco/sync-server installed.
mkdir my-sync && cd my-sync
npm init -y && npm pkg set type=module
npm install @zykeco/sync-server

# 2. Generate .env (READ_SECRET / WRITE_SECRET) and run migrations.
npx zyke-sync-startup

# 3. Create index.js with one line, then start.
echo "import '@zykeco/sync-server';" > index.js
node index.js
# → zyke-sync listening on http://localhost:3000
```

## Bins

| Command             | Purpose                                                                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zyke-sync-startup` | First-run setup. Runs `npm install`, generates/updates `.env` with crypto-random `READ_SECRET` and `WRITE_SECRET` (mode `0600`), creates the libsql data dir, then runs migrations. Idempotent. |
| `zyke-sync-upgrade` | Upgrades the package and migrates. `zyke-sync-upgrade --to 0.5.0` for a specific version; no arg defaults to `latest`.                                                                          |
| `zyke-sync-migrate` | Applies all pending Drizzle migrations against `DATABASE_URL`. Run by `startup` / `upgrade`; useful on its own for ad-hoc migrations.                                                           |

## Environment

The server reads these via `process.env` (and `.env` if present):

| Var            | Default               | Purpose                                                                                                                                                                                          |
| -------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`         | `3000`                | HTTP listen port.                                                                                                                                                                                |
| `DATABASE_URL` | `file:./data/sync.db` | libsql connection string. Accepts local SQLite (`file:`) or remote libsql/Turso.                                                                                                                 |
| `READ_SECRET`  | _required_            | Read-only secret: grants `data:read` on the REST data API, and is the password of the MCP consent screen and `client_credentials` grant.                                                         |
| `WRITE_SECRET` | _required_            | Bearer token for the sync write, delete and wipe endpoints. On the REST data API it holds `data:read`.                                                                                           |
| `PUBLIC_URL`   | _unset_               | Public base URL, e.g. `https://sync.example.com`. Used as the OAuth issuer for MCP discovery + redirect URLs. **Set this when running behind a TLS-terminating reverse proxy** (see MCP server). |

`zyke-sync-startup` generates 32-byte hex values for both secrets if they're missing, writes the file with mode `0600`, and leaves existing values alone on subsequent runs. It only fills in `PORT`, `DATABASE_URL`, `READ_SECRET` and `WRITE_SECRET`: every other line of `.env` (`API_KEYS`, `MCP_*`, comments) is kept as it is.

The REST data API and the MCP server have their own variables, see [REST data API](#rest-data-api) and [MCP server](#mcp-server).

## HTTP API

All sync endpoints (`/v1/sync`) take `Authorization: Bearer ${WRITE_SECRET}` and respond with JSON.

### Health

```
GET /v1/health  →  { ok: true, features: ["sharing", "scoped_keys"] }
```

`features` lists what this server supports beyond the base sync protocol, so the app knows what it can
promise: `sharing` (the [data sharing policy](#data-sharing), enforced on a change and on every write)
and `scoped_keys` (`API_KEYS` entries and MCP connections limited to some groups). Older servers answer
`{ ok: true }` only.

### Generic batch upsert

Storage is **schemaless**: every synced entity is a generic envelope stored in one `records`
table keyed by `(collection, id)`; the domain shape lives entirely in an opaque JSON `payload`.

```
POST /v1/sync/{collection}/batch

body:  { rows: RecordEnvelope[] }   // max 500
reply: { stored: string[], serverNowMs: number, filtered: number }
```

A `RecordEnvelope` is `{ id: string, updatedAt: number, payloadVersion: number, payload: object, attachment?: object | null }`.
Upserts by `(collection, id)` with a **last-write-wins** guard on `updatedAt`: older or equal
writes are ignored and left out of `stored`. `attachment` holds an optional heavy secondary blob
(e.g. an activity's heart-rate samples) and is excluded from list-style reads.

Every batch is filtered by the stored [data sharing policy](#data-sharing) first: a row of a group the
policy withholds is dropped, and withheld fields embedded in a shared row (the day's stress values on a
sleep session while `stress` is off, an activity's heart-rate samples while `heart_rate_minute` is off)
are stored as `null`. A dropped row is still acknowledged in `stored`, so the app's cursor moves;
`filtered` counts the dropped and the stripped rows.

While a sharing change or a wipe runs, batch and delete answer `423 { code: "data_deleting" }`; retry
later.

Known collections (anything else answers 404): `daily_metrics`, `weekly_metrics`, `sleep_sessions`,
`user_timezones`, `user_profile`, `daily_stress_burden`, `heart_rate_minute`, `hr_zone_history`,
`activities`, `instant_metrics`, `spo2_readings`, `log_entries`, `log_types`, `body_state_events`,
`vo2max_calibrations`, `assessment_snapshots`, `assessment_metrics`.

### Generic hard-delete

```
POST /v1/sync/{collection}/delete

body:  { ids: string[] }        // max 500
reply: { deleted: string[], serverNowMs: number }
```

Missing ids are silent successes (left out of `deleted`), so a delete is safe to retry.

### Wipe everything (destructive)

```
POST /v1/sync/wipe

body:  { confirm: "wipe-all-data" }
reply: { deleted: number, serverNowMs: number }
```

Deletes every record across all collections (blobs untouched) and reports how many. The literal `confirm` string is enforced at the protocol layer. The data sharing policy is kept. Answers `423 data_deleting` while a sharing change runs.

### Data sharing

The app decides which kinds of data (groups) it shares with this server. The server keeps that
choice as its policy and enforces it: on a change, on every write, and on every read of the REST API
and MCP.

```
GET /v1/sync/sharing
reply: { manifest, revision }

PUT /v1/sync/sharing
body:  { manifest, baseRevision }
reply: { manifest, revision }
```

Both take `Authorization: Bearer ${WRITE_SECRET}`. `manifest` is `{ v: 1, mode: "all" }` (everything,
also groups a later version adds) or `{ v: 1, mode: "custom", groups: [...] }` with groups from
`scores`, `heart`, `heart_rate_minute`, `sleep`, `stress`, `activity`, `body`, `logs`, `assessment`
(`basics`, the profile, units and time zones, is always shared). Without a stored policy the answer is
`{ manifest: { v: 1, mode: "all" }, revision: 0 }`.

A `PUT` stores the new policy and, in the same write transaction, deletes every record of a withheld
group and sets withheld embedded fields to `null` (the change feed reports both). It checks the whole
policy, not the difference to the previous one, so it also removes data that reached the server before
it enforced anything. A widening deletes nothing; the app then sends the newly shared data.

| Answer                                              | When                                                                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `200 { manifest, revision }`                        | The change is stored and enforced (revision + 1), or the manifest equals the stored one (no change, whatever `baseRevision` says). |
| `409 { code: "sharing_conflict", message, policy }` | `baseRevision` is not the stored revision; nothing changed, `policy` is the stored one.                                            |
| `400 bad_request`                                   | The body is not `{ manifest, baseRevision }`. Unknown group names are dropped.                                                     |
| `423 data_deleting`                                 | A wipe or another sharing change is running.                                                                                       |
| `429 rate_limited`                                  | More than 30 changes in an hour (`Retry-After` says when to retry).                                                                |

The policy lives next to the change feed state, outside the records, so a wipe keeps it.

Every accepted write, delete and wipe also updates the store's change feed, which the REST API's
`/v1/data/changes` reads: a skipped stale write does not appear in it, a delete leaves a tombstone
(kept 90 days, pruned at start and daily), and a wipe starts a new epoch, so cursors from before
it answer `410 cursor_expired`.

## REST data API

The server mounts the shared Zyke REST data API ([`@zykeco/data-api`](https://www.npmjs.com/package/@zykeco/data-api)),
the same API Zyke Cloud serves: same endpoints, query parameters, responses and errors. It reads the
synced records; it never writes.

| Path                   | Auth             | Purpose                                                                                                                   |
| ---------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/openapi.json` | none             | The OpenAPI 3.1 document of every endpoint (server URL: `PUBLIC_URL` if set).                                             |
| `GET /v1/whoami`       | any valid secret | `{ server: "self-hosted", scopes, keyId?, sharing }`                                                                      |
| `GET /v1/data/*`       | `data:read`      | Typed resources (daily metrics, sleep, activities, heart rate, …), raw records, and the change feed (`/v1/data/changes`). |

Read the OpenAPI document for the full list. Lists are cursor-paginated (`limit` up to 1000,
`nextCursor`), errors are `{ code, message, details? }` with the HTTP status, and every answer is
`Cache-Control: no-store`. A hidden Ready Score (the user's display preference) never leaves any
endpoint, and neither does data of a group the [data sharing policy](#data-sharing) withholds: a typed
resource of such a group answers `403 not_shared`, one outside the key's groups `403
insufficient_scope`, and mixed resources (daily metrics, raw records, the change feed) leave those
records out and list the groups in `meta.withheld`. `sharing` in `/v1/whoami` and
`/v1/data/collections` says what is shared and what the caller may read. There are no webhooks on the self-hosted server (a Zyke Cloud feature): `/v1/webhooks`
is not mounted.

### Credentials

Send exactly `Authorization: Bearer <secret>`: one token and nothing after it (the sync routes read the header the same way). MCP OAuth tokens are not accepted here. The self-hosted server has no webhooks, so no credential holds a webhook scope.

| Secret                       | Scopes                             | `keyId` in `/v1/whoami` |
| ---------------------------- | ---------------------------------- | ----------------------- |
| `READ_SECRET`                | `data:read`                        | none                    |
| `WRITE_SECRET`               | `data:read`                        | none                    |
| an `API_KEYS` entry          | `data:read`                        | the entry's name        |
| an `API_KEYS` entry + groups | `data:read:<group>`, one per group | the entry's name        |

`data:read` reads every group, also groups a later version adds; `data:read:<group>` reads that group
and `basics`. A key never reads more than the data sharing policy shares.

`API_KEYS` gives each integration its own read-only key, so you can hand one out and revoke it by
removing its entry (then restart). Add a third part to limit a key to some groups:
`name:secret:sleep|activity` reads sleep and activities (and `basics`) only. The keys work only on `/v1/whoami` and `/v1/data/*`: never on
`/v1/sync` and never on the MCP server. Secrets are compared in constant time and never logged.

| Var                | Default | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REST_API_ENABLED` | `true`  | `true` or `false` (any case; unset or empty means `true`). `false` leaves `/v1/data`, `/v1/whoami` and `/v1/openapi.json` unmounted (they answer 404); `/v1/sync`, `/v1/health` and MCP are unaffected. Any other value stops the server at startup.                                                                                                                                                                                                                                                                                                                                                                          |
| `API_KEYS`         | _empty_ | Extra read-only keys, comma separated: `name:secret` (every group) or `name:secret:groups` with the groups separated by `\|` (`scores`, `heart`, `heart_rate_minute`, `sleep`, `stress`, `activity`, `body`, `logs`, `assessment`; `basics` is always included and not listed). Names are 1 to 64 of `A-Z a-z 0-9 _ . -` and unique; each secret is one bearer token (`A-Z a-z 0-9 - . _ ~ + /`, optionally ending in `=`, no spaces), at least 32 characters, unique, and differs from `READ_SECRET`, `WRITE_SECRET` and `MCP_TOKEN_SECRET`. The server refuses to start otherwise, naming the entry (an unknown group too). |

```bash
# Generate one secret per key, then put the entries into .env as API_KEYS=name:secret,name:secret:groups
echo "API_KEYS=grafana:$(openssl rand -hex 32),coach:$(openssl rand -hex 32):sleep|activity" >> .env
```

### Verify it

```bash
HOST=https://sync.example.com
KEY='paste an API_KEYS secret or READ_SECRET here'

# The API is mounted (no credential needed):
curl -s $HOST/v1/openapi.json | head -c 200

# The key is accepted and holds data:read (a key with groups: data:read:<group> each):
curl -s -H "Authorization: Bearer $KEY" $HOST/v1/whoami
# -> {"server":"self-hosted","scopes":["data:read"],"keyId":"grafana","sharing":{...}}

# Read data:
curl -s -H "Authorization: Bearer $KEY" "$HOST/v1/data/collections"
curl -s -H "Authorization: Bearer $KEY" "$HOST/v1/data/daily-metrics?from=2026-12-01&limit=10"

# Follow every change since the last read (keep nextCursor between runs):
curl -s -H "Authorization: Bearer $KEY" "$HOST/v1/data/changes?limit=100"
```

A `401 unauthorized` means the token is not one of the secrets; a `404` on all three paths means
`REST_API_ENABLED=false`.

## MCP server

The server ships an [MCP](https://modelcontextprotocol.io) endpoint at `POST /mcp` that exposes read-only tools over your synced data. Auth supports two OAuth 2.1 flows:

- **`authorization_code` + PKCE** — for interactive clients like the Claude.ai web app and Claude Desktop "Custom Connectors". Dynamic Client Registration (RFC 7591) is supported.
- **`client_credentials`**: for headless agents / CLIs that hold the `READ_SECRET` directly. (`API_KEYS` entries are not accepted by MCP.)

### Required env vars

| Var                           | Default   | Purpose                                                                                                                                               |
| ----------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_ENABLED`                 | `true`    | Set `false` to disable the `/mcp` mount entirely.                                                                                                     |
| `MCP_CLIENT_ID`               | _req._    | Bootstrap client ID for the headless `client_credentials` grant. Public — pick anything memorable.                                                    |
| `MCP_TOKEN_SECRET`            | _req._    | HMAC key for signing access + refresh tokens. **Must be ≥ 32 chars (enforced at startup)** — generate with `openssl rand -hex 32`. Treat as a secret. |
| `MCP_TOKEN_TTL_SECONDS`       | `3600`    | Bearer (access) token lifetime.                                                                                                                       |
| `MCP_REFRESH_ENABLED`         | `true`    | Issue refresh tokens on the auth-code grant so clients renew without re-login. `false` to disable.                                                    |
| `MCP_REFRESH_TTL_SECONDS`     | `2592000` | Sliding refresh-token lifetime (30 d). Each refresh re-issues with a fresh window.                                                                    |
| `MCP_REFRESH_MAX_TTL_SECONDS` | `7776000` | Absolute cap on a refresh chain from first issue (90 d). After this, re-auth is required.                                                             |

### HTTPS requirement & `PUBLIC_URL`

The MCP authorization-code flow (OAuth 2.1) requires **HTTPS** in production — claude.ai and other MCP clients refuse to follow `http://` authorization endpoints. The sync server itself terminates plain HTTP; run it behind a reverse proxy (Caddy / Traefik / nginx) that terminates TLS.

**Set `PUBLIC_URL` to your public HTTPS URL** so discovery + redirect URLs are correct:

```
PUBLIC_URL=https://sync.example.com
```

When `PUBLIC_URL` is set, it always wins. Without it, the server falls back to `X-Forwarded-Proto` + `X-Forwarded-Host` from the proxy, then to the request URL as last resort. The fallback is fragile (depends on the proxy setting the headers correctly), so the explicit env var is recommended for any production deployment.

### Endpoints

| Method | Path                                      | Purpose                                                                       |
| ------ | ----------------------------------------- | ----------------------------------------------------------------------------- |
| GET    | `/.well-known/oauth-authorization-server` | RFC 8414 metadata (root-level, what MCP clients probe).                       |
| GET    | `/.well-known/oauth-protected-resource`   | RFC 9728 resource metadata pointing back to the AS.                           |
| POST   | `/mcp/register`                           | Dynamic Client Registration (RFC 7591).                                       |
| GET    | `/mcp/authorize`                          | Consent screen (PKCE flow).                                                   |
| POST   | `/mcp/authorize`                          | Consent form submit — issues an authorization code.                           |
| POST   | `/mcp/oauth/token`                        | Token endpoint (`authorization_code`, `client_credentials`, `refresh_token`). |
| POST   | `/mcp`                                    | MCP JSON-RPC. Requires `Authorization: Bearer <token>`.                       |

### Connecting Claude.ai (web or desktop) as a custom connector

1. **Deploy your server with `PUBLIC_URL` + `MCP_*` env vars set** behind a TLS-terminating proxy. Confirm:
   - `https://YOUR_HOST/.well-known/oauth-authorization-server` returns JSON
   - The `issuer` field in that JSON is your **`https://`** URL, not `http://`. (If it's `http`, set `PUBLIC_URL` and restart.)
2. **Open Claude.ai → Settings → Connectors → Add custom connector.**
3. **Server URL:** enter `https://YOUR_HOST/mcp` (the `/mcp` path matters — that's the JSON-RPC endpoint, not the host root).
4. **Click Connect.** Claude.ai will:
   - Fetch the discovery doc at `/.well-known/oauth-authorization-server`.
   - Self-register via `POST /mcp/register`.
   - Open a new tab to `https://YOUR_HOST/mcp/authorize?...`.
5. **On the consent screen:** verify the "Redirects to" line shows `https://claude.ai/api/mcp/auth_callback`. Paste your `READ_SECRET` into the form, check the groups the client may read, and click **Authorize**.
6. **You're done.** Claude.ai redirects back, exchanges the code for a bearer token, and the connector goes online. The read tools (`query_collection`, `list_daily_metrics`, `list_sleep_sessions`, `list_activities`, `list_log_entries`, `list_assessments`, `get_activity`, `get_user_profile`, …) become available in the chat tool picker.

Claude Desktop's "Add custom connector" flow is identical — same form, same URL.

#### Which data a connection reads

The consent screen lists the groups of your data. Groups your data sharing policy does not share are
shown disabled (they are not on the server). The groups you check are signed into the connection's
access and refresh tokens (`scope`, e.g. `data:read:sleep data:read:activity`; with every group checked
`data:read`, which includes groups added later), and a refresh keeps them. The connection then sees
only the tools of those groups, `query_collection` offers only their collections, and its instructions
name what it cannot read. To change a connection's groups, connect it again; to revoke every
connection at once, rotate `MCP_TOKEN_SECRET`. Tokens issued before groups existed, and
`client_credentials` tokens (they hold the read secret), read everything the policy shares. The token
response carries `scope`, and the discovery documents list `scopes_supported`.

#### What if Claude.ai shows a 404 at `/authorize`?

That means it's hitting the host root instead of the discovered path. Two causes:

- The discovery doc isn't reachable. Curl `https://YOUR_HOST/.well-known/oauth-authorization-server` and confirm you get JSON, not your reverse proxy's 404 page. Add the path to your proxy rules.
- You're on `@zykeco/sync-server < 0.7.0`. Upgrade — the auth-code flow ships from 0.7.0 onward.

#### Token / client lifetime

- Bearer (access) tokens expire after `MCP_TOKEN_TTL_SECONDS` (default 1 h).
- When `MCP_REFRESH_ENABLED` is on (default), the auth-code grant also returns a **refresh token**. Clients (claude.ai, Claude Code) silently exchange it for a new access token via `grant_type=refresh_token`, so you no longer re-run the consent flow every time the access token expires. Refresh tokens are stateless and signed: they keep working across server restarts and slide forward on each use, up to the `MCP_REFRESH_MAX_TTL_SECONDS` cap. Because they are stateless, this is sliding re-issuance, **not** reuse-detected rotation: the refresh token you just exchanged stays valid until its own expiry (it is not invalidated by the re-issue), and individual tokens **cannot be revoked** before then — rotate `MCP_TOKEN_SECRET` to invalidate all of them at once.
- DCR client registrations are **in-memory** — they don't survive a server restart. Refresh tokens do (the client binding is in the signature), so a restart no longer forces a re-login; only brand-new connections need DCR to re-run, which claude.ai does automatically.

### Connecting from headless agents (`client_credentials`)

```bash
# 1. Get a token using your READ_SECRET as the client secret.
curl -X POST https://YOUR_HOST/mcp/oauth/token \
  -d grant_type=client_credentials \
  -d client_id=$MCP_CLIENT_ID \
  -d client_secret=$READ_SECRET

# 2. Use the access_token to call MCP.
curl -X POST https://YOUR_HOST/mcp \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The `authorization_code` grant additionally returns a `refresh_token`. To renew
an access token without re-running the consent flow:

```bash
curl -X POST https://YOUR_HOST/mcp/oauth/token \
  -d grant_type=refresh_token \
  -d client_id=$CLIENT_ID \
  -d refresh_token=$REFRESH_TOKEN
# -> { access_token, token_type, expires_in, refresh_token }  (a new refresh_token is re-issued)
```

(The headless `client_credentials` grant does **not** return a refresh token — it
just re-requests with the static secret.)

## Data model

One `records` table keyed by `(collection, id)`: `{ updatedAt, payloadVersion, payload (JSON), attachment (JSON, optional), syncedAt }`, plus the change feed (`change_seq`, `record_tombstones`, `store_meta`). The domain shape of each collection lives in `payload` and is owned by the app; the REST data API maps it onto its typed resources.

All timestamps are epoch milliseconds. `id`s are client-generated: a non-negative integer or a string of 1–128 characters (no autoincrement on the server; the type is kept, so `5` and `"5"` are different ids).

## Programmatic use

```ts
import '@zykeco/sync-server'; // auto-starts on import using process.env
```

There is no module API to embed the server in another process — the package is import-to-run by design.

## Compatibility

| Runtime    | Status                     |
| ---------- | -------------------------- |
| Node ≥ 24  | ✅                         |
| Bun / Deno | ❌ (libsql native binding) |

For embedded/edge runtimes, point a stock Node deployment at a remote libsql (Turso) URL.

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE).
