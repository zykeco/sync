# @zykeco/sync-server

## 0.5.0

### Minor Changes

- [`9cc1917`](https://github.com/zykeco/sync/commit/9cc19171501819de4a2be582ccf2137987c8fe68) Thanks [@ps73](https://github.com/ps73)! - Add sync support for five new namespaces: `user-timezones`, `user-profile`, `daily-stress-burden`, `heart-rate-minute`, and `hr-zone-history`. Each ships TypeBox wire schemas, a server-core `Store` interface, a libsql-backed store, `POST /batch` + `POST /delete` routes, and is included in `/wipe`. The `WipeAck.wiped` payload and `WipeResult` now include the five new counters.

### Patch Changes

- Updated dependencies [[`9cc1917`](https://github.com/zykeco/sync/commit/9cc19171501819de4a2be582ccf2137987c8fe68)]:
  - @zykeco/sync-protocol@0.5.0
  - @zykeco/server-core@0.5.0

## 0.4.0

### Minor Changes

- [`40e767d`](https://github.com/zykeco/sync/commit/40e767d14ac1abda410a28907b4d1c8fbde45d43) Thanks [@ps73](https://github.com/ps73)! - Publish `@zykeco/sync-server` to npm and add a migrate CLI.
  - Flip `private` → public, set `publishConfig.access: public`, populate `files` to include `dist/` and `drizzle/`.
  - New `zyke-sync-migrate` bin — loads `dotenv`, opens libsql, runs all drizzle migrations, exits. Doesn't require READ/WRITE secrets.
  - Cross-package deps now use semver (`@zykeco/sync-protocol@^0.3.0`, `@zykeco/server-core@^0.3.0`).
  - Engines pinned to `node >= 24` and `npm >= 11`.
  - Removed from changeset `ignore`, so future changesets bump it like the other packages.

  Pairs with the new `apps/self-host/` directory, which installs this package and uses `zyke-sync-migrate` for first-run setup and upgrades.

- [`a2e5581`](https://github.com/zykeco/sync/commit/a2e5581121425de183fec534402755617e63e22e) Thanks [@ps73](https://github.com/ps73)! - Ship `zyke-sync-startup` and `zyke-sync-upgrade` as bins alongside `zyke-sync-migrate`.
  - `zyke-sync-startup` — runs `npm install` in cwd, generates/updates `.env` (`PORT`, `DATABASE_URL`, crypto-random `READ_SECRET`/`WRITE_SECRET`, mode `0600`), creates the libsql data dir if `DATABASE_URL` is `file:`, then invokes `zyke-sync-migrate`.
  - `zyke-sync-upgrade` — parses `--to <version>` / `--to=<version>` / no arg (defaults to `latest`), runs `npm install @zykeco/sync-server@<target>`, then invokes `zyke-sync-migrate`.

  `apps/self-host/` is now a minimal template: its `scripts.startup` and `scripts.upgrade` are pass-throughs to the bins.

### Patch Changes

- Updated dependencies [[`94abda5`](https://github.com/zykeco/sync/commit/94abda5e73320b0fb8087847439c4f7e72304e9c)]:
  - @zykeco/sync-protocol@0.4.0
  - @zykeco/server-core@0.4.0
