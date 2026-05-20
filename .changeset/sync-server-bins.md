---
'@zykeco/sync-server': minor
---

Ship `zyke-sync-startup` and `zyke-sync-upgrade` as bins alongside `zyke-sync-migrate`.

- `zyke-sync-startup` — runs `npm install` in cwd, generates/updates `.env` (`PORT`, `DATABASE_URL`, crypto-random `READ_SECRET`/`WRITE_SECRET`, mode `0600`), creates the libsql data dir if `DATABASE_URL` is `file:`, then invokes `zyke-sync-migrate`.
- `zyke-sync-upgrade` — parses `--to <version>` / `--to=<version>` / no arg (defaults to `latest`), runs `npm install @zykeco/sync-server@<target>`, then invokes `zyke-sync-migrate`.

`apps/self-host/` is now a minimal template: its `scripts.startup` and `scripts.upgrade` are pass-throughs to the bins.
