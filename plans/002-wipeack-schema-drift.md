# Plan 002: Bring the WipeAck protocol schema back in sync with the server's 10-namespace wipe response

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat fcee2b6..HEAD -- packages/sync-protocol/src/schemas/wipe.ts packages/sync-client/src/wipe.ts apps/sync-server/src/routes/wipe.ts`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live code before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `fcee2b6`, 2026-06-11

## Why this matters

PR #21 added the `activities` and `activityHeartRate` sync namespaces. The server's wipe route now deletes and reports **10** namespaces, and the sync-client's `WipeResult` type promises 10 counts — but the published wire contract `WipeAck` in `@zykeco/sync-protocol` still lists only **8**. The client validates the server response against the stale 8-field schema and then force-casts to the 10-field type (`ack as WipeResult`), so the two new counts are typed as `number` but never schema-checked. Against the first-party server this happens to work (TypeBox tolerates extra properties by default); against any third-party server that implements the published contract faithfully, `wiped.activities` would be `undefined` while the type says `number`. The protocol package is explicitly "the canonical data contract" — it must not lag the implementation.

## Current state

- `packages/sync-protocol/src/schemas/wipe.ts:18-30` — the stale schema:

  ```ts
  export const WipeAck = Type.Object({
    wiped: Type.Object({
      dailyMetrics: Type.Integer({ minimum: 0 }),
      weeklyMetrics: Type.Integer({ minimum: 0 }),
      sleepSessions: Type.Integer({ minimum: 0 }),
      userTimezones: Type.Integer({ minimum: 0 }),
      userProfile: Type.Integer({ minimum: 0 }),
      dailyStressBurden: Type.Integer({ minimum: 0 }),
      heartRateMinute: Type.Integer({ minimum: 0 }),
      hrZoneHistory: Type.Integer({ minimum: 0 }),
    }),
    serverNowMs: Type.Integer(),
  });
  ```

  Missing: `activities`, `activityHeartRate`.

- `apps/sync-server/src/routes/wipe.ts:65-79` — the server response includes all 10 keys (`...,  activities, activityHeartRate`), in that order. This file is correct; do not change it.

- `packages/sync-client/src/wipe.ts` — `WipeResult.wiped` already declares all 10 fields including `activities: number; activityHeartRate: number;`, validates with `fetchJson(WipeAck, ...)`, then `return ack as WipeResult;`. Once the schema carries all 10 fields, `Static<typeof WipeAck>` matches `WipeResult` and the cast can be dropped.

- Release convention (root `README.md`, "Releasing"): every publishable change needs a changeset file created with `npx changeset`; CI/release workflow handles versioning and publishing. Recent exemplar: `.changeset/` files in git history, e.g. commit `925f1da chore: add changeset for activity sync namespaces`.

## Commands you will need

| Purpose           | Command                                                  | Expected on success       |
| ----------------- | -------------------------------------------------------- | ------------------------- |
| Install           | `npm ci`                                                 | exit 0                    |
| Build             | `npm run build`                                          | exit 0                    |
| Typecheck         | `npm run typecheck`                                      | exit 0                    |
| sync-client tests | `npm run test --workspace @zykeco/sync-client`           | all pass                  |
| Server tests      | `npm run test --workspace @zykeco/sync-server`           | all pass                  |
| Changeset         | `npx changeset` (interactive) or write the file manually | `.changeset/*.md` created |

## Scope

**In scope**:

- `packages/sync-protocol/src/schemas/wipe.ts`
- `packages/sync-client/src/wipe.ts` (only to remove the now-redundant cast)
- `.changeset/<generated-name>.md` (create)
- `packages/sync-protocol/test/schemas.test.ts` — only if plan 001 already landed; then extend the WipeAck assertion to the 10-field shape.
- `plans/README.md` (status row)

**Out of scope** (do NOT touch):

- `apps/sync-server/src/routes/wipe.ts` — already returns the correct 10 keys.
- `WipeRequest` / `WIPE_CONFIRM_TOKEN` in the same file — unchanged.
- Do not add `additionalProperties: false` to `WipeAck.wiped` — older clients pinned to protocol 0.7.x must keep validating responses from newer servers; tightening it is a compatibility decision for the maintainer, not this plan.

## Git workflow

- Branch: `advisor/002-wipeack-schema-drift`
- Conventional commit, e.g. `fix(sync-protocol): add activities namespaces to WipeAck`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Extend the schema

In `packages/sync-protocol/src/schemas/wipe.ts`, add to `WipeAck.wiped`, after `hrZoneHistory`:

```ts
activities: Type.Integer({ minimum: 0 }),
activityHeartRate: Type.Integer({ minimum: 0 }),
```

**Verify**: `npm run build && npm run typecheck` → exit 0.

### Step 2: Drop the redundant cast in sync-client

In `packages/sync-client/src/wipe.ts`, change `return ack as WipeResult;` to `return ack;`. If the typecheck rejects this (field order/optionality mismatch between `Static<typeof WipeAck>` and `WipeResult`), prefer redefining `WipeResult` as `export type WipeResult = Static<typeof WipeAck>;` over keeping the cast — but only if the resulting public type is structurally identical to the current declaration.

**Verify**: `npm run typecheck` → exit 0; `npm run test --workspace @zykeco/sync-client` → all pass.

### Step 3: Changeset

Create a changeset (run `npx changeset`, or write `.changeset/wipeack-ten-namespaces.md` by hand):

```md
---
'@zykeco/sync-protocol': minor
'@zykeco/sync-client': patch
---

WipeAck now includes the activities and activityHeartRate wipe counts, matching what the server has returned since the activity namespaces were added.
```

(`changeset version` will handle the dependent range bumps for server-core/sync-server at release time; do not edit version fields manually.)

**Verify**: `ls .changeset/*.md` shows the new file; `npm test` from root → exit 0.

## Test plan

- If plan 001's `packages/sync-protocol/test/schemas.test.ts` exists, add: `Value.Check(WipeAck, <full 10-key sample>)` → true, and a sample missing `activities` → false.
- If plan 001 has not landed, the existing `sync-client` vitest suite plus typecheck is the gate; note in your report that schema-level assertions are deferred to plan 001.

## Done criteria

- [ ] `grep -n "activityHeartRate" packages/sync-protocol/src/schemas/wipe.ts` → 1 match
- [ ] `grep -n "as WipeResult" packages/sync-client/src/wipe.ts` → no matches
- [ ] `npm run build && npm run typecheck && npm test` exit 0 from root
- [ ] A `.changeset/*.md` exists naming sync-protocol (minor) and sync-client (patch)
- [ ] `git status` shows no files modified outside the in-scope list
- [ ] `plans/README.md` status row updated

## STOP conditions

Stop and report back (do not improvise) if:

- The server response in `apps/sync-server/src/routes/wipe.ts` no longer matches the 10 keys listed here.
- Removing the cast in Step 2 forces any change to the _exported_ `WipeResult` shape beyond what Step 2 allows.
- Tests fail in a way that suggests a consumer depends on the 8-field validation behavior.

## Maintenance notes

- Whenever a new sync namespace is added (the repo does this often — see PRs #9, #21), `WipeAck`, the wipe route, the wipe stores, and `WipeResult` must all change together. A grep for one of the existing namespace names across `packages/` and `apps/` is the checklist until the duplication is consolidated.
- Reviewer focus: confirm the changeset bump levels (minor for the schema addition on a 0.x package) match the repo's convention from past changesets.
