# Plan 003: Patch the Hono advisory, drop the unnecessary CORS credentials header, and warn when PUBLIC_URL is unset

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat fcee2b6..HEAD -- apps/sync-server/src/routes/mcp.ts apps/sync-server/src/index.ts package-lock.json`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `fcee2b6`, 2026-06-11

## Why this matters

Three small, independent hardening items, none currently exploitable but all cheap to close:

1. The installed `hono` is **4.12.19**; `npm audit` flags hono ≤ 4.12.20 with four moderate advisories (Set-Cookie injection GHSA-3hrh-pfw6-9m5x, JWT scheme bypass GHSA-f577-qrjj-4474, IPv6 deny-rule bypass GHSA-xrhx-7g5j-rcj5, percent-encoded mount routing GHSA-2gcr-mfcq-wcc3). The affected features (cookie helper, JWT middleware, IP restriction, `app.mount`) are not used in this codebase, but a clean `npm audit` keeps the signal usable for self-hosters.
2. `addCorsHeaders` in the MCP routes echoes any `Origin` **and** sets `Access-Control-Allow-Credentials: true`. The server uses no cookies anywhere (verified: zero cookie usage in `apps/` and `packages/`), and MCP auth is header-borne bearer tokens, so the credentials header currently grants nothing — but it is a loaded footgun: the day any cookie (e.g. a consent session) is added, every website on the internet becomes a credentialed origin.
3. When `PUBLIC_URL` is unset, OAuth discovery/issuer URLs are derived from `X-Forwarded-Proto`/`Host` request headers (`issuerFrom` in the MCP routes). `src/env.ts:8-14` already documents that production should set `PUBLIC_URL`; a startup warning makes the footgun visible to self-hosters who didn't read that comment.

## Current state

- `package-lock.json` — resolves `hono` to 4.12.19 (check: `node -p "require('./node_modules/hono/package.json').version"`). `apps/sync-server/package.json` declares `"hono": "^4.6.0"`; `packages/sync-client` has it as a devDependency. The fix is lockfile-only — 4.12.21+ satisfies `^4.6.0`.

- `apps/sync-server/src/routes/mcp.ts:469-483`:

  ```ts
  function addCorsHeaders(c: CorsCtx): void {
    const origin = c.req.header('origin') ?? '*';
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Allow-Credentials', 'true');
    c.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    ...
  }
  ```

  Existing tests assert the origin echo (`apps/sync-server/test/mcp/integration.test.ts:336,347,359,370` check `access-control-allow-origin` equals `https://claude.ai`). **No test asserts the credentials header**, so removing it breaks nothing. The origin echo itself stays — browser-based MCP clients (claude.ai) need it, and with header-borne tokens it is safe.

- `apps/sync-server/src/index.ts` — full current contents (17 lines): loads env, creates db, runs migrations, builds app, `serve(...)` with a `console.info` listen line. Tests boot via `buildApp` in `test/helpers.ts`, never via `index.ts`, so changes here are not test-visible.

## Commands you will need

| Purpose           | Command                                        | Expected on success                      |
| ----------------- | ---------------------------------------------- | ---------------------------------------- |
| Install           | `npm ci`                                       | exit 0                                   |
| Audit             | `npm audit --omit=dev`                         | `found 0 vulnerabilities` (after Step 1) |
| Build + typecheck | `npm run build && npm run typecheck`           | exit 0                                   |
| Server tests      | `npm run test --workspace @zykeco/sync-server` | all pass                                 |
| Full gate         | `npm test` (root)                              | exit 0                                   |

## Scope

**In scope**:

- `package-lock.json` (via `npm audit fix` / `npm update hono` only)
- `apps/sync-server/src/routes/mcp.ts` (the `addCorsHeaders` function and its doc comment only)
- `apps/sync-server/src/index.ts` (add one warning block)
- `.changeset/<name>.md` (create — sync-server patch)
- `plans/README.md` (status row)

**Out of scope** (do NOT touch):

- The origin-echo behavior and the rest of the CORS header set — claude.ai integration depends on them and tests pin them.
- `issuerFrom` / `X-Forwarded-*` handling in `mcp.ts` — honoring forwarded headers with a documented `PUBLIC_URL` override is the intended design.
- `apps/sync-server/package.json` dependency ranges — `^4.6.0` already admits the fixed version; do not tighten it.
- `src/env.ts` — `publicUrl` stays optional; do not make it required (it would break local dev and tests).

## Git workflow

- Branch: `advisor/003-dependency-and-cors-hardening`
- Conventional commits, e.g. `fix(sync-server): drop unused CORS credentials header, warn on unset PUBLIC_URL` and `chore: bump hono past advisory GHSA-3hrh-pfw6-9m5x`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Bump hono in the lockfile

Run `npm audit fix` (if it changes anything beyond hono/`@hono/node-server`, STOP and report). Fallback if audit fix is too broad: `npm update hono`.

**Verify**: `npm audit --omit=dev` → `found 0 vulnerabilities`; `node -p "require('./node_modules/hono/package.json').version"` → ≥ 4.12.21; `git diff --name-only` → only `package-lock.json`.

### Step 2: Remove the credentials header

In `apps/sync-server/src/routes/mcp.ts`, delete the line `c.header('Access-Control-Allow-Credentials', 'true');` from `addCorsHeaders`. Extend the function's doc comment (lines ~460-463) with one sentence stating why credentials are deliberately NOT allowed: auth is header-borne bearer tokens only; if cookies are ever introduced, the permissive origin echo must be replaced with an allowlist first.

**Verify**: `npm run build && npm run test --workspace @zykeco/sync-server` → all pass (including the four CORS assertions in `test/mcp/integration.test.ts`).

### Step 3: Startup warning for unset PUBLIC_URL

In `apps/sync-server/src/index.ts`, after `const env = loadEnv();`, add:

```ts
if (env.mcp && !env.publicUrl) {
  console.warn(
    'PUBLIC_URL is not set: OAuth discovery URLs will be derived from request headers. ' +
      'Set PUBLIC_URL for production deployments behind a proxy.',
  );
}
```

**Verify**: `npm run typecheck` → exit 0. Optional manual check: `READ_SECRET=r WRITE_SECRET=w MCP_CLIENT_ID=c MCP_TOKEN_SECRET=$(printf 'x%.0s' {1..32}) PORT=0 DATABASE_URL='file::memory:' npm run start --workspace @zykeco/sync-server` prints the warning then the listen line (Ctrl-C to stop; requires a prior `npm run build`).

### Step 4: Changeset

Create `.changeset/cors-and-hono-hardening.md`:

```md
---
'@zykeco/sync-server': patch
---

Remove the unused Access-Control-Allow-Credentials CORS header, warn at startup when PUBLIC_URL is unset while MCP is enabled, and bump hono past GHSA-3hrh-pfw6-9m5x.
```

**Verify**: `npm test` from root → exit 0.

## Test plan

- Existing CORS assertions in `apps/sync-server/test/mcp/integration.test.ts` are the regression net for Step 2 — they must pass unchanged.
- Optionally add one assertion next to the existing ones (line ~336): `assert.equal(res.headers.get('access-control-allow-credentials'), null);` — follow the surrounding test's style if you do.

## Done criteria

- [ ] `npm audit --omit=dev` → 0 vulnerabilities
- [ ] `grep -n "Allow-Credentials" apps/sync-server/src/routes/mcp.ts` → no matches
- [ ] `grep -n "PUBLIC_URL is not set" apps/sync-server/src/index.ts` → 1 match
- [ ] `npm run build && npm run typecheck && npm run lint && npm test` exit 0 from root
- [ ] A `.changeset/*.md` exists with a sync-server patch bump
- [ ] `git status` clean outside the in-scope list; `plans/README.md` updated

## STOP conditions

Stop and report back (do not improvise) if:

- `npm audit fix` wants to change any package other than hono / `@hono/node-server`, or wants a semver-major bump.
- Any existing MCP test fails after removing the credentials header (would mean a client contract depends on it).
- You find any cookie usage that has appeared since this plan was written (`grep -rni cookie apps/sync-server/src packages/*/src`) — the CORS change then needs a different design.

## Maintenance notes

- If a cookie-based session is ever added to the consent flow, the origin echo in `addCorsHeaders` becomes a real vulnerability — that future PR must introduce an origin allowlist.
- The hono range `^4.6.0` will pick up future advisories silently; self-hosters get fixes via `zyke-sync-upgrade`. Re-run `npm audit` in CI if that signal should be continuous (deliberately not added here).
