# Plan 001: Add tests for the sync write path, auth middleware, and wipe; give server-core and sync-protocol real test suites

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat fcee2b6..HEAD -- apps/sync-server/src/routes apps/sync-server/test packages/server-core packages/sync-protocol`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `fcee2b6`, 2026-06-11

## Why this matters

The repo's test suite covers the MCP/OAuth surface well (`apps/sync-server/test/mcp/`, 7 test files) but has **zero tests** for the product's core: the bearer-secret auth middleware, the `/v1/sync/*` write/delete routes, and the destructive `/v1/sync/wipe` endpoint. Separately, `packages/server-core` (which contains `verifySecret`, the security primitive every route depends on) and `packages/sync-protocol` (the published wire contract) have **no test files at all** — their `"test": "node --test"` scripts pass vacuously in CI, so a regression in either package would sail through. This plan establishes the verification baseline that later plans (especially the atomic-wipe change in plan 004 and any future refactor of the per-namespace route/store duplication) depend on.

## Current state

- `apps/sync-server/src/routes/auth.ts` — `extractBearer` + `requireAuth` middleware. Untested. Full current contents:

  ```ts
  // apps/sync-server/src/routes/auth.ts:8-24
  function extractBearer(c: Context): string | undefined {
    const header = c.req.header('authorization') ?? c.req.header('Authorization');
    if (!header) return undefined;
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return undefined;
    return token;
  }

  export function requireAuth(level: AccessLevel, auth: AuthConfig): MiddlewareHandler {
    return async (c, next) => {
      const presented = extractBearer(c);
      if (!verifySecret(presented, level, auth)) {
        return c.json({ code: 'unauthorized', message: 'invalid or missing bearer token' }, 401);
      }
      await next();
    };
  }
  ```

- `apps/sync-server/src/routes/daily-metrics.ts` — representative sync route (all 10 namespace routes follow this shape). `POST /batch` requires the **write** secret, validates with `DailyMetricsBatchWrite`, calls `store.upsertBatch`, returns `{ stored, serverNowMs }`. `POST /delete` takes `{ ids }`, returns `{ deleted, serverNowMs }`.

- `apps/sync-server/src/stores/daily-metrics.ts:33` — the LWW guard on upsert: `where: sql\`excluded.updated_at > ${dailyMetrics.updatedAt}\``. An incoming row with an **older or equal** `updatedAt` must NOT overwrite; a **newer** one must. This is deliberate behavior — characterize it, don't change it.

- `apps/sync-server/src/routes/wipe.ts:37-80` — `POST /v1/sync/wipe`, write secret required, body must be `{ "confirm": "wipe-all-data" }` (`WipeRequest` schema, `WIPE_CONFIRM_TOKEN` constant in `packages/sync-protocol/src/schemas/wipe.ts:8`). Calls `wipeAll()` on all 10 stores via `Promise.all`, responds `{ wiped: { dailyMetrics: <count>, ... }, serverNowMs }` with 10 namespace counts.

- `apps/sync-server/test/helpers.ts` — existing test harness. `startTestApp(overrides)` boots the real app on a temp SQLite file and returns `{ url, db, env, close }`. Default secrets: `readSecret: 'read-test-secret'`, `writeSecret: 'write-test-secret'`. Tests insert seed rows directly via `ctx.db.insert(...)` with schema objects imported from `../../src/db/schema.js` — see `apps/sync-server/test/mcp/integration.test.ts:1-50` for the exemplar pattern (`node:test` + `node:assert/strict`, `describe`/`it`/`before`/`after`).

- `packages/server-core/src/auth.ts` — `verifySecret(presented, required, config)`: write level matches only `writeSecret`; read level matches `readSecret` OR `writeSecret`; `undefined` presented → false. Constant-time compare with early length check.

- `packages/sync-protocol/src/schemas/daily-metric.ts` — `DailyMetricWrite = { id, isoDate, metricKey, value, createdAt, updatedAt }` (TypeBox). `DailyMetricsBatchWrite = { rows: DailyMetricWrite[] (maxItems 500) }`.

- `packages/server-core/package.json` and `packages/sync-protocol/package.json` both have `"test": "node --test"` and **zero** `*.test.ts` files anywhere in the package.

- Conventions: ESM throughout, `.js` extensions on relative imports in source, TypeScript strict. The sync-server test runner is `node --import tsx --test 'test/**/*.test.ts'` (see `apps/sync-server/package.json`), so server tests can import TS source directly. `server-core`/`sync-protocol` have no tsx — their tests must import the **built package by name** (e.g. `import { verifySecret } from '@zykeco/server-core'`), which resolves through the workspace symlink to `dist/`; run `npm run build` first.

## Commands you will need

| Purpose             | Command                                          | Expected on success         |
| ------------------- | ------------------------------------------------ | --------------------------- |
| Install             | `npm ci`                                         | exit 0                      |
| Build all packages  | `npm run build` (repo root)                      | exit 0                      |
| Typecheck           | `npm run typecheck`                              | exit 0                      |
| Lint                | `npm run lint`                                   | exit 0                      |
| Server tests        | `npm run test --workspace @zykeco/sync-server`   | all pass, includes new file |
| server-core tests   | `npm run test --workspace @zykeco/server-core`   | `pass N` with N > 0         |
| sync-protocol tests | `npm run test --workspace @zykeco/sync-protocol` | `pass N` with N > 0         |
| Everything          | `npm test` (repo root)                           | exit 0                      |

## Scope

**In scope** (the only files you should modify/create):

- `apps/sync-server/test/sync-routes.test.ts` (create)
- `packages/server-core/test/auth.test.ts` (create)
- `packages/server-core/package.json` (test script only)
- `packages/sync-protocol/test/schemas.test.ts` (create)
- `packages/sync-protocol/package.json` (test script only)
- `plans/README.md` (status row)

**Out of scope** (do NOT touch):

- Any file under `apps/sync-server/src/` or `packages/*/src/` — this plan is tests-only; if a test reveals a product bug, STOP and report it instead of fixing it.
- `apps/sync-server/test/mcp/*` — existing MCP tests stay as they are.
- No changeset is needed: no published code changes (test/ is not in any package's `files` array; verify that remains true).

## Git workflow

- Branch: `advisor/001-sync-route-auth-wipe-tests`
- Conventional commits, matching repo style (e.g. `test(sync-server): cover auth middleware, sync routes, and wipe` — compare `git log --oneline`, e.g. `ddbff19 test(sync-server): unit + integration coverage for mcp and oauth`).
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Server route + auth + wipe tests

Create `apps/sync-server/test/sync-routes.test.ts`, modeled structurally on `apps/sync-server/test/mcp/integration.test.ts` (node:test, `startTestApp` in `before`, `ctx.close()` in `after`). Cover, using `fetch` against `ctx.url`:

Auth (on `POST /v1/sync/daily-metrics/batch`):

1. No `Authorization` header → 401, body `{ code: 'unauthorized', ... }`.
2. Read secret (`Bearer read-test-secret`) on this write route → 401.
3. Wrong scheme (`Basic write-test-secret`) → 401.
4. Bearer with trailing garbage (`Bearer write-test-secret extra`) → assert whatever the middleware actually does (the `split(' ')` in `extractBearer` takes only the second token, so this should authenticate — characterize the actual behavior, do not change it).
5. Correct `Bearer write-test-secret` → 200.

Write path (`/v1/sync/daily-metrics`): 6. Valid batch `{ rows: [{ id: 1, isoDate: '2026-01-05', metricKey: 'hrv_rmssd', value: 42.5, createdAt: 1000, updatedAt: 1000 }] }` → 200, body has `stored: [1]` and numeric `serverNowMs`; confirm the row exists via `ctx.db.select().from(dailyMetrics)`. 7. Invalid body (row missing `metricKey`) → 400 with `{ code: 'bad_request' }`. 8. Malformed JSON body → 400 with `{ code: 'bad_request', message: 'invalid JSON body' }`. 9. LWW characterization: after (6), push same `id: 1` with `updatedAt: 500, value: 99` → 200, but DB row still has `value: 42.5`; then push `updatedAt: 2000, value: 77` → DB row now has `value: 77`. 10. `POST /delete` with `{ ids: [1] }` → 200, `deleted: [1]`, row gone from DB.

Wipe (`/v1/sync/wipe`): 11. Read secret → 401. Missing/incorrect `confirm` value → 400. 12. Seed at least two tables directly via `ctx.db.insert` (e.g. `dailyMetrics` and `userTimezones` — copy the seed style from `integration.test.ts`), then `POST /v1/sync/wipe` with write secret and `{ confirm: 'wipe-all-data' }` → 200; assert the `wiped` object reports the right counts for the seeded tables and `0` for the others, and assert both tables are empty afterwards via `ctx.db.select`. Note the response has **10** namespace keys (including `activities` and `activityHeartRate`).

**Verify**: `npm run build && npm run test --workspace @zykeco/sync-server` → all tests pass including the new file (expect ~12 new `it` blocks).

### Step 2: server-core auth unit tests

Create `packages/server-core/test/auth.test.ts` using `node:test` + `node:assert/strict`, importing `{ verifySecret }` from `'@zykeco/server-core'` (requires `npm run build` first). Use a config like `{ readSecret: 'r-secret-1', writeSecret: 'w-secret-1' }`. Cases:

- write secret + `'write'` → true; read secret + `'write'` → false
- read secret + `'read'` → true; write secret + `'read'` → true (write implies read)
- `undefined` presented → false (both levels)
- wrong value of the same length → false; wrong length → false

Change `packages/server-core/package.json` test script from `"node --test"` to `"node --test 'test/**/*.test.ts'"` so discovery is explicit. (Node ≥ 24 strips types from `.ts` test files natively; the test file must use only erasable TS syntax — plain imports and type annotations, no `enum`/`namespace`.)

**Verify**: `npm run test --workspace @zykeco/server-core` → output reports `pass` count ≥ 7, exit 0.

### Step 3: sync-protocol schema contract tests

Create `packages/sync-protocol/test/schemas.test.ts` importing from `'@zykeco/sync-protocol'` and `Value` from `'@sinclair/typebox/value'`. Cases:

- `Value.Check(DailyMetricWrite, <valid sample from Step 1.6>)` → true; missing `metricKey` → false; `value: 'x'` (wrong type) → false.
- `Value.Check(WipeRequest, { confirm: 'wipe-all-data' })` → true; `{ confirm: 'yes' }` → false; extra property → false (`additionalProperties: false`).
- A smoke assertion that key exports exist and are objects: `DailyMetricsBatchWrite`, `WipeAck`, `WIPE_CONFIRM_TOKEN === 'wipe-all-data'`.

Change `packages/sync-protocol/package.json` test script to `"node --test 'test/**/*.test.ts'"` as in Step 2.

**Verify**: `npm run test --workspace @zykeco/sync-protocol` → `pass` count ≥ 6, exit 0.

### Step 4: Full-repo gate

**Verify**: from the repo root: `npm run build && npm run typecheck && npm run lint && npm test` → all exit 0.

## Test plan

This plan IS the test plan — see Steps 1–3 for the case list. Structural exemplar: `apps/sync-server/test/mcp/integration.test.ts`.

## Done criteria

- [ ] `npm run build && npm run typecheck && npm run lint && npm test` all exit 0 from the repo root
- [ ] `apps/sync-server/test/sync-routes.test.ts` exists and covers auth (401/200 matrix), batch validation, LWW guard, delete, and wipe
- [ ] `npm run test --workspace @zykeco/server-core` reports ≥ 7 passing tests (was 0)
- [ ] `npm run test --workspace @zykeco/sync-protocol` reports ≥ 6 passing tests (was 0)
- [ ] `git status` shows no modified files outside the in-scope list
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- Any characterization test reveals behavior that contradicts this plan's description (e.g. read secret IS accepted on a write route, or the LWW guard overwrites on older `updatedAt`) — that is a product bug to report, not to fix here.
- `node --test 'test/**/*.test.ts'` cannot run `.ts` files in server-core/sync-protocol on the installed Node version (check `node --version` ≥ 24). Do not add tsx or new devDependencies without reporting first.
- The wipe response does not contain 10 namespace keys (the protocol's `WipeAck` schema only lists 8 — that known drift is fixed by plan 002; your test asserts against the live server response, not the schema).
- Importing `'@zykeco/server-core'` / `'@zykeco/sync-protocol'` fails after `npm run build`.

## Maintenance notes

- Plan 004 (atomic wipe) relies on the wipe tests written here as its regression net; plan 002 (WipeAck drift) touches the same wipe response shape.
- If a generic route/store factory is ever introduced (the per-namespace duplication noted in `plans/README.md`), these tests are the characterization net — they must pass unchanged.
- Reviewer focus: the LWW test (Step 1.9) is the highest-value assertion in the file; make sure it actually asserts DB state, not just HTTP 200.
