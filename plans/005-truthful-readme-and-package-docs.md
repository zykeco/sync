# Plan 005: Make the root README match reality and add READMEs to the two published packages that lack them

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat fcee2b6..HEAD -- README.md packages/sync-protocol packages/server-core`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: docs
- **Planned at**: commit `fcee2b6`, 2026-06-11

## Why this matters

The root README describes a repo that no longer exists, and wrong docs are worse than missing docs — they send contributors, self-hosters, and coding agents down dead paths. Concretely wrong today: it claims `packages/sync-server` and `packages/mcp-server` (actual: `apps/sync-server`, with MCP embedded in it), an `apps/reference-deploy` (actual: `apps/self-host`), a `docs/` directory with four files (does not exist), "Build tool: pnpm workspaces. Test: vitest. Runtime: Node 22+ / Bun" (actual: npm workspaces, mixed `node --test` + vitest, `"node": ">=24"` in every package.json), and a Status checklist of unchecked boxes for packages that have long since shipped (sync-server is at 0.9.0 on npm). Additionally, `@zykeco/sync-protocol` and `@zykeco/server-core` are published to npm with `README.md` in their `files` arrays — but the file doesn't exist in either package, so their npm pages have no documentation.

## Current state

- `README.md` (root, 169 lines) — sections: Why this exists / Architecture (ASCII diagram showing 4 packages incl. a separate `@zykeco/mcp-server`) / Packages (describes `@zykeco/sync-server` as blob-storage-centric, `@zykeco/mcp-server` as a separate package) / Key Architectural Boundaries / Repo Layout (wrong tree, promises `docs/`) / Status (stale checklist, line ~146 has the pnpm/vitest/Node-22 claim) / Releasing (this section is **accurate** — keep it).
- Actual workspaces (from root `package.json` + disk):
  - `packages/sync-protocol` 0.7.0 — TypeBox schemas + shared types; `src/schemas/` has 13 schema files (daily-metric, weekly-metric, sleep-session, user-timezone, user-profile, daily-stress-burden, heart-rate-minute, hr-zone-history, activities, activity-heart-rate, blob, common, wipe) plus `errors.ts`.
  - `packages/server-core` 0.6.0 — `AuthConfig`/`verifySecret` (two-secret auth primitive) + per-namespace storage interfaces (`src/` has one interface file per namespace + `blobs.ts` `BlobStore` interface, currently unimplemented by any server).
  - `packages/sync-client` 0.6.0 — fetch-based push client (push + wipe; no pull/restore yet). Has a README — use it as the structural exemplar.
  - `apps/sync-server` 0.9.0 — published Hono + Drizzle + libsql server; sync write API, wipe, OAuth 2.1 (+PKCE, refresh) MCP read surface; ships `zyke-sync-migrate`/`zyke-sync-startup`/`zyke-sync-upgrade` bins. Has a README.
  - `apps/self-host` (private) — deploy template wrapping `@zykeco/sync-server`.
- Both README-less packages already list `"README.md"` in `package.json` `files`, so creating the files automatically includes them in the next publish.
- E2EE blob backup: schema table + `BlobStore` interface + protocol `blob.ts` exist, but **no server routes or client support** — the README must describe this as planned/not-yet-implemented, not as a current feature.
- The mobile-side framing in "Why this exists" / "Key Architectural Boundaries" (E2EE on device, two-secret model, server never sees backup plaintext, read API as a separate opt-in trust tier) reflects intent — keep the prose, but make clear what is shipped vs. planned.

## Commands you will need

| Purpose                              | Command                                                                                 | Expected on success                   |
| ------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------- |
| Lint/format (covers md via prettier) | `npm run format:check`                                                                  | exit 0 (run `npm run format` to fix)  |
| Full gate                            | `npm test` (root)                                                                       | exit 0 (docs must not break anything) |
| Publish dry-run                      | `npm run --workspace @zykeco/sync-protocol --workspace @zykeco/server-core publish:dry` | tarball listing includes README.md    |

## Scope

**In scope**:

- `README.md` (root — rewrite the inaccurate sections; keep "Releasing")
- `packages/sync-protocol/README.md` (create)
- `packages/server-core/README.md` (create)
- `.changeset/<name>.md` (create — patch bumps so the new READMEs reach npm)
- `plans/README.md` (status row)

**Out of scope** (do NOT touch):

- `packages/sync-client/README.md` and `apps/sync-server/README.md` — already exist and are accurate enough; not in this plan's audit scope.
- Any source code, package.json fields other than nothing (no package.json changes needed), CI config.
- Do not create a `docs/` directory — either the README stops promising it (preferred, do that) or writing those docs happens in a future plan.

## Git workflow

- Branch: `advisor/005-truthful-readme-and-package-docs`
- Conventional commit, e.g. `docs: align root README with actual repo layout; add protocol/server-core READMEs`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Rewrite the stale parts of the root README

Edit `README.md`:

1. **Architecture diagram + Packages section**: reflect the five real workspaces. MCP is a feature _inside_ `@zykeco/sync-server` (OAuth 2.1 authorization_code + PKCE + optional refresh tokens), not a separate package. `@zykeco/server-core` exists and deserves its own subsection (storage interfaces + auth primitives shared by server implementations).
2. **Repo Layout tree**: the actual tree (`packages/{sync-protocol,server-core,sync-client}`, `apps/{sync-server,self-host}`). Remove the `docs/` entries.
3. **Tooling line**: "Build tool: npm workspaces. Tests: `node --test` (server, protocol, server-core) and vitest (sync-client). Runtime: Node 24+."
4. **Status section**: replace the stale checklist with an honest shipped/planned split. Shipped: protocol schemas (10 sync namespaces), sync write API + wipe, MCP read surface with OAuth, push-only client, self-host template + startup/upgrade/migrate CLIs. Planned (keep these as unchecked items — they are real intent): E2EE blob backup/restore endpoints, client restore/pull, standalone docs.
5. Keep "Why this exists", the boundary prose (mark blob/E2EE as planned), and the entire "Releasing" section.

**Verify**: `grep -nE "pnpm|mcp-server|reference-deploy|Node 22|docs/architecture" README.md` → no matches.

### Step 2: packages/sync-protocol/README.md

Create it, modeled on the tone/structure of `packages/sync-client/README.md`. Must cover: what the package is (the canonical wire contract — TypeBox schemas + TS types), install (`npm i @zykeco/sync-protocol @sinclair/typebox`), the namespace list (the 13 schema modules with one line each), a short usage example (`Value.Check(DailyMetricWrite, payload)`), the error-codes export, and a versioning note (every other zyke-sync package pins against this one; breaking schema changes are coordinated releases). State that `blob.ts` envelope types are for the planned E2EE backup feature.

**Verify**: `npm run --workspace @zykeco/sync-protocol publish:dry` → file list includes `README.md`.

### Step 3: packages/server-core/README.md

Create it: what the package is (storage interfaces + shared server primitives so alternative server implementations can stay protocol-compatible), the two-secret auth model (`AuthConfig`, `verifySecret` — write secret implies read), the per-namespace `*Store` interface pattern with one interface listed as an example (`DailyMetricsStore`: `upsertBatch`/`deleteBatch`/`wipeAll`), a pointer to `@zykeco/sync-server` as the reference implementation, and a note that `BlobStore` is an interface for the planned blob backup feature with no shipped implementation yet.

**Verify**: `npm run --workspace @zykeco/server-core publish:dry` → file list includes `README.md`.

### Step 4: Changeset + format

Create `.changeset/package-readmes.md`:

```md
---
'@zykeco/sync-protocol': patch
'@zykeco/server-core': patch
---

Add package READMEs so the npm pages document the wire contract and the storage interfaces.
```

Run `npm run format` (prettier formats markdown; lint-staged would do this on commit anyway).

**Verify**: `npm run format:check` → exit 0; `npm test` → exit 0.

## Test plan

No code changes — the gates are `format:check`, the two `publish:dry` runs, and the greps in the done criteria.

## Done criteria

- [ ] `grep -nE "pnpm|mcp-server|reference-deploy|Node 22" README.md` → no matches
- [ ] `packages/sync-protocol/README.md` and `packages/server-core/README.md` exist and appear in their `publish:dry` file lists
- [ ] Root README's "Releasing" section is byte-identical to before (`git diff README.md` shows no hunk in it)
- [ ] `npm run format:check` and `npm test` exit 0
- [ ] A `.changeset/*.md` exists with patch bumps for both packages
- [ ] `git status` clean outside the in-scope list; `plans/README.md` updated

## STOP conditions

Stop and report back (do not improvise) if:

- Reality contradicts this plan's claims (e.g. a `docs/` directory or a `packages/mcp-server` has appeared since `fcee2b6`).
- You are unsure whether a feature is shipped or planned — check for a mounted route in `apps/sync-server/src/app.ts` (shipped) vs. interface-only (planned); if still ambiguous, list it under planned and flag it in your report rather than guessing.
- Writing accurate package docs would require describing behavior you cannot verify in the code.

## Maintenance notes

- The Status section will drift again — it now states what IS, so each shipped feature (blob routes, client restore) must flip its line. Plan 002/004 maintenance notes carry the same "namespace checklist" theme.
- Reviewer focus: no overclaiming. Every sentence in the new package READMEs must be checkable against `src/`.
