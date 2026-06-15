# Plan 006: Add a CLAUDE.md so coding agents can build, test, and navigate this repo without reverse-engineering it

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**: `git diff --stat fcee2b6..HEAD -- package.json apps/sync-server/package.json packages`
> If the workspace scripts changed since this plan was written, verify every
> command you write into CLAUDE.md against the live package.json files.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none (but if plans 001/005 have landed, reflect their changes — see Step 2)
- **Category**: dx
- **Planned at**: commit `fcee2b6`, 2026-06-11

## Why this matters

This repo has no `CLAUDE.md`/`AGENTS.md`. Plans in `plans/` are written for agent executors, and the repo has real conventions an agent must know (npm not pnpm, two different test runners, build-before-test for cross-package imports, changesets for every publishable change, conventional commits enforced by commitlint, husky + lint-staged on commit). Today every agent re-derives these by trial and error; a 60-line CLAUDE.md fixes that permanently.

## Current state

- No `CLAUDE.md` or `AGENTS.md` exists at the repo root (verified at `fcee2b6`).
- Facts to encode (all verified against `package.json` files at `fcee2b6` — re-verify against live files before writing):
  - Monorepo: **npm workspaces** (`apps/*`, `packages/*`), ESM everywhere, Node ≥ 24, TypeScript strict, relative imports use `.js` extensions.
  - Workspaces: `packages/sync-protocol` (TypeBox wire contract), `packages/server-core` (storage interfaces + `verifySecret` auth primitive), `packages/sync-client` (fetch push client), `apps/sync-server` (published Hono + Drizzle/libsql server with MCP + OAuth), `apps/self-host` (private deploy template).
  - Root commands: `npm run build` (builds in dependency order — protocol → server-core → sync-client → sync-server), `npm run typecheck`, `npm run lint` / `lint:fix`, `npm run format` / `format:check`, `npm test` (all workspaces, `--if-present`).
  - Per-workspace tests: `npm run test --workspace @zykeco/sync-server` (`node --import tsx --test 'test/**/*.test.ts'` — imports TS source directly); `npm run test --workspace @zykeco/sync-client` (vitest). **Cross-package imports resolve to `dist/` via workspace symlinks, so run `npm run build` before server tests after changing `packages/*`.**
  - Server dev loop: `npm run dev --workspace @zykeco/sync-server` (tsx watch); env vars required: `READ_SECRET`, `WRITE_SECRET`; optional: `PORT`, `DATABASE_URL`, `PUBLIC_URL`, `MCP_*` — see `apps/sync-server/.env.example` and `apps/sync-server/src/env.ts`.
  - Conventions: conventional commits (commitlint enforces on commit-msg hook); husky + lint-staged auto-fix staged files; **every change to a publishable package needs a `.changeset/*.md`** (see root README "Releasing"); DB schema changes go through `npm run db:generate --workspace @zykeco/sync-server` (drizzle-kit) and the generated SQL in `apps/sync-server/drizzle/` is committed.
  - Architectural rules worth stating: sync routes/stores come in lockstep sets — adding a namespace touches protocol schema + server-core interface + route + store + sync-client push spec (+ `WipeAck` + wipe route + MCP tool where applicable); the MCP read surface is opt-in and read-only; never log or commit secret values.

## Commands you will need

| Purpose                           | Command                                                          | Expected on success    |
| --------------------------------- | ---------------------------------------------------------------- | ---------------------- |
| Verify every command you document | run it                                                           | matches what you wrote |
| Full gate                         | `npm run build && npm run typecheck && npm run lint && npm test` | exit 0                 |

## Scope

**In scope**:

- `CLAUDE.md` (create, repo root)
- `plans/README.md` (status row)

**Out of scope**: everything else. No source, no config, no README changes.

## Git workflow

- Branch: `advisor/006-claude-md`
- Conventional commit: `docs: add CLAUDE.md for coding agents`
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Write CLAUDE.md

Create `CLAUDE.md` with these sections, in this order, containing the facts from "Current state" (terse, imperative, no marketing prose; target ≤ 80 lines):

1. **What this repo is** — 2 sentences.
2. **Layout** — the five workspaces, one line each.
3. **Commands** — a table: build, typecheck, lint, format, test (all + per-workspace), dev server, db:generate. Include the build-before-test rule.
4. **Conventions** — commits, changesets, `.js` import extensions, two test runners, drizzle migrations are committed artifacts.
5. **Gotchas** — `npm test` passes vacuously for workspaces without test files (if plan 001 has landed, drop or reword this); secrets live in env vars, never in code or fixtures (test helpers use obvious fake values — keep it that way); `apps/self-host/.env` is a real local secrets file, gitignored — never read or commit it.

Every command line in the file must be one you actually ran successfully during this plan.

**Verify**: `npm run format:check` → exit 0 (prettier covers md); every documented command exits 0 when run.

### Step 2: Reconcile with landed plans

Check `plans/README.md` status: if 001 is DONE, the "vacuous tests" gotcha is stale — reflect the new reality (protocol/server-core have suites). If 005 is DONE, make sure CLAUDE.md doesn't contradict the rewritten README.

**Verify**: `grep -c "" CLAUDE.md` → ≤ ~100 lines; no claim contradicts a file on disk.

## Test plan

Not applicable (docs file). Gate = format check + command verification.

## Done criteria

- [ ] `CLAUDE.md` exists at repo root, ≤ ~100 lines, with the five sections above
- [ ] Every command in it was executed and exited 0 during this plan
- [ ] `npm run format:check` exits 0
- [ ] `git status` shows only `CLAUDE.md` and `plans/README.md` changed
- [ ] `plans/README.md` status row updated

## STOP conditions

- A documented command fails when you run it — report instead of documenting a broken command.
- You feel the urge to document aspirational behavior (features from the README's planned list) — CLAUDE.md states only what is true on disk.

## Maintenance notes

- CLAUDE.md rots like any doc; the commands table is the highest-value, lowest-rot part. Keep architectural narrative minimal so there is less to rot.
- If the per-namespace duplication is ever consolidated behind factories, the "adding a namespace" checklist here must be rewritten.
