# zyke-sync

Sync and backup infrastructure for Zyke. Self-hosted, source-available. Home of the sync server, the platform-agnostic sync client, the shared protocol package, and the MCP server that demonstrates Zyke's data-openness promise.

This repo lives outside the mobile app on purpose: protocol, client logic, and server share a tight contract and benefit from moving together. Native platform glue (background tasks, secure storage, on-device encryption) stays in the mobile app and consumes `@zykeco/sync-client` as a published package.

---

## Why this exists

Zyke's product principle is **Data Openness over Lock-in**: _"Your body, your data, your choice what to do with it."_ This repo is the structural expression of that principle. Anyone can run their own sync server, restore backups to a new device, and connect third-party tools (including an MCP server for LLM agents) to their own data — using the same authentication path everyone else uses.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    @zykeco/sync-protocol                       │
│   Schemas · API types · Validation · Wire-format contract    │
└────────────┬──────────────────┬─────────────────┬────────────┘
             │                  │                 │
             ▼                  ▼                 ▼
   ┌──────────────────┐  ┌───────────────┐  ┌──────────────┐
   │ @zykeco/sync-    │  │ @zykeco/sync- │  │ @zykeco/mcp- │
   │ server           │  │ client        │  │ server       │
   │                  │  │               │  │              │
   │ Two-Secret auth  │  │ Platform-     │  │ Read-only    │
   │ Blob storage     │  │ agnostic TS   │  │ MCP surface  │
   │ Read API         │  │ State mach.   │  │ over user    │
   │                  │  │ Retry/queue   │  │ data         │
   └──────────────────┘  └───────────────┘  └──────────────┘
                                │
                                │ consumed by
                                ▼
                       ┌──────────────────┐
                       │ Mobile app       │
                       │                  │
                       │  Native glue:    │
                       │  - SecureStore   │
                       │  - Background    │
                       │    sync          │
                       │  - SQLite        │
                       │  - E2EE crypto   │
                       └──────────────────┘
```

---

## Packages

### `@zykeco/sync-protocol`

The canonical data contract. Versioned carefully — every other package pins against it.

**Contains:**

- Data schemas (HRV, sleep, Body State, scores, baselines, user profile)
- API request/response types
- Wire-format validation
- Encryption envelope types (metadata about the blob — never the blob itself)
- Error codes and protocol constants

**Does NOT contain:**

- Encryption primitives (those live in the mobile app — server never sees plaintext)
- HTTP client code
- Server runtime code

**Two deliberate exceptions to being schemaless.** The first is
`UserProfilePayload` and its helpers (`readUserPreferences`,
`renderPreferenceInstructions`, `hidesReadyScore`, `withoutHiddenScores`). Every
other collection's payload is opaque to a server, but `user_profile` carries the
user's display preferences — units, language, and whether they opted out of
seeing a composite score — which a server must interpret to tell an MCP client
how to present the data. Typing it once here is what keeps the self-hosted server
and the hosted one from drifting.

The second is the Daily Log: `LogEntryPayload`/`readLogEntry` for an entry, and
`readLogDefinitions`, `resolveLogDefinitionLabel` and `isUserLogDefinitionId` for
the definitions describing what the user tracks. Same reason — a server has to
name what an entry refers to, and only the definitions the user authored travel
(the shipped catalog is content every app build already has). The definitions
ride the profile as two JSON strings rather than a collection of their own, so
the parsing has to live somewhere both servers share.

Both are **read-side narrowing only**, never wired into a request validator:
every collection shares one route and one schema whose `payload` is an open
object, so a newer client can add a field without 400-ing against an older
server. Every field is optional, and an absent field narrows to `null` and is
omitted from the rendered guidance rather than defaulted — asserting "metric" to
an imperial user is worse than saying nothing.

Published to npm as the public data contract for third-party integrations.

### `@zykeco/sync-server`

Self-hosted, source-available. Stateless except for blob storage and a small metadata table.

**Scope (deliberately minimal):**

- Encrypted blob upload/download (server cannot read content)
- Read-only API over user metrics (consumed by the MCP server, third-party clients)
- Two-Secret auth model:
  - **Write secret** — used by the mobile app for backup uploads and full data writes
  - **Read secret** — used by the MCP server and external integrations for read-only API access
- Docker Compose deploy, single binary or single-file Node/Bun process
- Single-user by design

### `@zykeco/sync-client`

Platform-agnostic TypeScript. Pure logic — no native imports.

**Contains:**

- Sync state machine (idle / syncing / conflict / error states)
- HTTP client wrapping the protocol
- Retry and backoff logic
- Blob chunking and verification
- Conflict resolution policies
- Queue persistence interface (consumer provides storage adapter)

**Does NOT contain:**

- Background task scheduling (mobile-side)
- Secure secret storage (mobile-side, via SecureStore)
- SQLite or filesystem access (mobile-side)
- E2EE encryption primitives (mobile-side — client transports pre-encrypted bytes)

The mobile app wraps this with native glue. The boundary keeps `@zykeco/sync-client` testable in pure Node and reusable from a future desktop client.

### `@zykeco/mcp-server`

A small MCP server that exposes a user's Zyke data over the read API to LLM agents. The public demonstration of data openness — a working integration that uses only the same Two-Secret auth any third party would use.

Imports `@zykeco/sync-protocol` and `@zykeco/sync-client` (read-only mode). No special access path.

---

## Key Architectural Boundaries

**Server never sees plaintext.** Backup blobs are E2EE-encrypted on the device before upload. The server stores opaque encrypted bytes plus metadata (size, content type, timestamps). Encryption primitives live in the mobile app; `@zykeco/sync-client` handles transport of already-encrypted bytes.

**Read API is structured, not encrypted.** The read API surface (HRV, sleep, scores, etc.) is opt-in per metric and stored server-side with encryption-at-rest only. This is a separate trust tier from the E2EE backup — the user activates each metric explicitly. Default: all metrics off.

**Protocol package is the only thing every consumer shares.** Server, client, and MCP server all pin against `@zykeco/sync-protocol`. Breaking changes there are coordinated releases.

---

## Repo Layout

```
zyke-sync/
├── packages/
│   ├── sync-protocol/       # @zykeco/sync-protocol
│   ├── sync-server/         # @zykeco/sync-server
│   ├── sync-client/         # @zykeco/sync-client
│   └── mcp-server/          # @zykeco/mcp-server
├── apps/
│   └── reference-deploy/    # Docker Compose example for self-hosting
├── docs/
│   ├── architecture.md
│   ├── self-hosting.md
│   ├── api-reference.md
│   └── two-secret-auth.md
├── LICENSE
└── README.md
```

Build tool: pnpm workspaces. Test: vitest. Runtime: Node 22+ / Bun.

---

## Status

- [ ] `@zykeco/sync-protocol` — schemas drafted
- [ ] `@zykeco/sync-server` — minimal blob storage + read API
- [ ] `@zykeco/sync-client` — state machine + transport
- [ ] `@zykeco/mcp-server` — read-only MCP demo
- [ ] Reference Docker Compose deploy
- [ ] Self-hosting docs

Milestone: end-to-end backup + restore from mobile, plus MCP server reading metrics, against a self-hosted instance.

## Releasing

Releases are automated via [Changesets](https://github.com/changesets/changesets). Each publishable package versions independently.

1. Make your change in a feature branch and open a PR.
2. Run `npx changeset` from the repo root; pick the affected packages and bump severity, write a one-line summary. Commit the generated `.changeset/*.md` file with your PR.
3. Merge the PR. CI runs lint, typecheck, test, and `publish:dry`.
4. The **release** workflow opens (or updates) a `chore(release): version packages` PR with the version bumps + changelogs.
5. Merge that PR. Only changed packages are published to npm (with provenance), Git tags are pushed, and a GitHub Release is created per package.
