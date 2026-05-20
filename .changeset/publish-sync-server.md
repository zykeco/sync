---
'@zykeco/sync-server': minor
---

Publish `@zykeco/sync-server` to npm and add a migrate CLI.

- Flip `private` → public, set `publishConfig.access: public`, populate `files` to include `dist/` and `drizzle/`.
- New `zyke-sync-migrate` bin — loads `dotenv`, opens libsql, runs all drizzle migrations, exits. Doesn't require READ/WRITE secrets.
- Cross-package deps now use semver (`@zykeco/sync-protocol@^0.3.0`, `@zykeco/server-core@^0.3.0`).
- Engines pinned to `node >= 24` and `npm >= 11`.
- Removed from changeset `ignore`, so future changesets bump it like the other packages.

Pairs with the new `apps/self-host/` directory, which installs this package and uses `zyke-sync-migrate` for first-run setup and upgrades.
