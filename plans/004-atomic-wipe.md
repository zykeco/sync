# Plan 004: Make /v1/sync/wipe atomic — all 10 namespace deletions in one transaction

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat fcee2b6..HEAD -- apps/sync-server/src/routes/wipe.ts apps/sync-server/src/app.ts apps/sync-server/src/db`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: MED
- **Depends on**: plans/001-sync-route-auth-wipe-tests.md (the wipe tests are this change's regression net)
- **Category**: bug
- **Planned at**: commit `fcee2b6`, 2026-06-11

## Why this matters

`POST /v1/sync/wipe` is the "delete everything" endpoint — a privacy-relevant operation for a health-data server. Today it issues 10 independent `DELETE` statements via `Promise.all`, one per namespace store. If deletion N fails (disk error, locked database), deletions 1..N-1 are already committed: the user gets a 500 **and** a half-wiped database, with no rollback and no signal of which namespaces survived. A concurrent sync push can also interleave between the deletes. Wrapping the deletions in a single SQLite transaction makes wipe all-or-nothing.

## Current state

- `apps/sync-server/src/routes/wipe.ts` — `wipeRoutes(stores, auth)` takes an object with all 10 store instances and runs:

  ```ts
  // apps/sync-server/src/routes/wipe.ts:41-63 (abridged)
  const [dailyMetrics, weeklyMetrics, ...] = await Promise.all([
    stores.dailyMetrics.wipeAll(),
    stores.weeklyMetrics.wipeAll(),
    ... // 10 stores total, each an independent DELETE
  ]);
  ```

  Response: `{ wiped: { dailyMetrics, weeklyMetrics, sleepSessions, userTimezones, userProfile, dailyStressBurden, heartRateMinute, hrZoneHistory, activities, activityHeartRate }, serverNowMs: Date.now() }`. The response shape must not change.

- Each store's `wipeAll()` (e.g. `apps/sync-server/src/stores/daily-metrics.ts:44-47`) is `const result = await db.delete(<table>); return result.rowsAffected;`.

- `apps/sync-server/src/db/client.ts` — `createDb(databaseUrl)` returns `drizzle(createClient({ url }), { schema })` from `drizzle-orm/libsql`; the exported `Db` type is `ReturnType<typeof createDb>`. Drizzle's libsql driver supports interactive transactions: `await db.transaction(async (tx) => { ... })` where `tx` supports the same `.delete()` API.

- `apps/sync-server/src/app.ts:57` — the wipe route is mounted with the stores object; `buildApp(db, env)` has `db` in scope, so passing `db` instead is a local change.

- All 10 table objects are exported from `apps/sync-server/src/db/schema.ts`: `dailyMetrics`, `weeklyMetrics`, `sleepSessions`, `userTimezones`, `userProfile`, `dailyStressBurden`, `heartRateMinute`, `hrZoneHistory`, `activities`, `activityHeartRate`. (There is also an unused `blobs` table — leave it out of the wipe; that's a deliberate product decision tracked separately.)

## Commands you will need

| Purpose           | Command                                        | Expected on success                      |
| ----------------- | ---------------------------------------------- | ---------------------------------------- |
| Install           | `npm ci`                                       | exit 0                                   |
| Build + typecheck | `npm run build && npm run typecheck`           | exit 0                                   |
| Server tests      | `npm run test --workspace @zykeco/sync-server` | all pass, incl. wipe tests from plan 001 |
| Full gate         | `npm test` (root)                              | exit 0                                   |

## Scope

**In scope**:

- `apps/sync-server/src/routes/wipe.ts`
- `apps/sync-server/src/app.ts` (the `wipeRoutes(...)` call site only)
- `apps/sync-server/test/sync-routes.test.ts` (extend wipe tests if needed)
- `.changeset/<name>.md` (create — sync-server patch)
- `plans/README.md` (status row)

**Out of scope** (do NOT touch):

- `packages/server-core` — the `wipeAll()` methods stay on the published store interfaces; other server implementations may use them. Do not remove or change them.
- `apps/sync-server/src/stores/*` — per-store `wipeAll` implementations stay as-is.
- The wipe response shape and the `WipeRequest`/confirm-token contract.

## Git workflow

- Branch: `advisor/004-atomic-wipe`
- Conventional commit, e.g. `fix(sync-server): run wipe deletions in a single transaction`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Rewrite the wipe route over a transaction

Change `wipeRoutes` to take the db handle instead of the stores object:

```ts
import { Hono } from 'hono';
import type { AuthConfig } from '@zykeco/server-core';
import { WipeRequest } from '@zykeco/sync-protocol';

import type { Db } from '../db/client.js';
import * as schema from '../db/schema.js';
import { requireAuth } from './auth.js';
import { parseJsonBody } from './validate.js';

export function wipeRoutes(db: Db, auth: AuthConfig): Hono {
  const app = new Hono();

  app.post('/', requireAuth('write', auth), async (c) => {
    const body = await parseJsonBody(c, WipeRequest);
    if (body instanceof Response) return body;

    const wiped = await db.transaction(async (tx) => ({
      dailyMetrics: (await tx.delete(schema.dailyMetrics)).rowsAffected,
      weeklyMetrics: (await tx.delete(schema.weeklyMetrics)).rowsAffected,
      sleepSessions: (await tx.delete(schema.sleepSessions)).rowsAffected,
      userTimezones: (await tx.delete(schema.userTimezones)).rowsAffected,
      userProfile: (await tx.delete(schema.userProfile)).rowsAffected,
      dailyStressBurden: (await tx.delete(schema.dailyStressBurden)).rowsAffected,
      heartRateMinute: (await tx.delete(schema.heartRateMinute)).rowsAffected,
      hrZoneHistory: (await tx.delete(schema.hrZoneHistory)).rowsAffected,
      activities: (await tx.delete(schema.activities)).rowsAffected,
      activityHeartRate: (await tx.delete(schema.activityHeartRate)).rowsAffected,
    }));

    return c.json({ wiped, serverNowMs: Date.now() });
  });

  return app;
}
```

Note the deletes run **sequentially inside the transaction** (an object literal with `await`s evaluates in order) — do not use `Promise.all` inside an interactive libsql transaction.

**Verify**: `npm run typecheck` → exit 0.

### Step 2: Update the call site

In `apps/sync-server/src/app.ts`, replace the stores-object argument at the `wipeRoutes(...)` mount (around line 57) with `db`. Remove any store imports/instantiations that were used **only** by the wipe route — but check each one first: every store is also passed to its own namespace route, so most likely nothing else changes.

**Verify**: `npm run build && npm run test --workspace @zykeco/sync-server` → all pass, including plan 001's wipe tests (response shape unchanged: 10 keys with correct counts).

### Step 3: Changeset

Create `.changeset/atomic-wipe.md`:

```md
---
'@zykeco/sync-server': patch
---

The wipe endpoint now deletes all namespaces in a single transaction, so a failure mid-wipe rolls back instead of leaving a partially wiped database.
```

**Verify**: `npm test` from root → exit 0.

## Test plan

- Plan 001's wipe tests are the primary net (auth, confirm token, counts, tables actually empty). They must pass unchanged.
- Add one test to `apps/sync-server/test/sync-routes.test.ts`: two consecutive wipes — the second returns all-zero counts (verifies `rowsAffected` plumbs through the transaction correctly).
- Atomicity itself (rollback on mid-wipe failure) is impractical to induce through the public API without fault injection; do not build a fault-injection harness for this. State in your report that rollback is covered by SQLite's transaction semantics, not by a test.

## Done criteria

- [ ] `grep -n "Promise.all" apps/sync-server/src/routes/wipe.ts` → no matches
- [ ] `grep -n "db.transaction" apps/sync-server/src/routes/wipe.ts` → 1 match
- [ ] `npm run build && npm run typecheck && npm run lint && npm test` exit 0 from root
- [ ] Wipe response still has exactly the 10 namespace keys (assert via plan 001's test)
- [ ] A `.changeset/*.md` exists with a sync-server patch bump
- [ ] `git status` clean outside the in-scope list; `plans/README.md` updated

## STOP conditions

Stop and report back (do not improvise) if:

- `db.transaction` does not exist or does not typecheck on the `Db` type (would mean the drizzle/libsql version in the lockfile lacks interactive transactions — report the version).
- `tx.delete(...)` does not expose `rowsAffected` (check the actual result type; do not guess an alternative field).
- Plan 001's wipe tests are absent (001 not yet executed) — this plan's risk profile assumed that net exists.
- Any test failure that suggests libsql `file:` URLs reject interactive transactions.

## Maintenance notes

- When a new namespace is added, its table must be added to this transaction AND to `WipeAck` (see plan 002's maintenance note — same lockstep checklist).
- Reviewer focus: the deletes are sequential inside the transaction on purpose; flag any "optimization" back to `Promise.all` inside the transaction.
- Deferred: the `blobs` table is not wiped (no blob feature is live — see the direction notes in `plans/README.md`). If blob storage ships, decide then whether wipe covers it.
