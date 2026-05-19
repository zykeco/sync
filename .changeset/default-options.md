---
'@zykeco/sync-client': minor
---

Add `client.setDefaultOptions({ url, secret?, token?, onProgress? })`.

Pins defaults for subsequent `sync()` / `wipe()` calls so the caller can omit them. Validates the inputs immediately by running the same `GET /v1/health` + credential probe used by the regular handshake, and only commits the defaults on success. Call-site options override the pinned defaults. `url` is now optional on `sync()` and `wipe()` when defaults are set. New `client.defaults` getter exposes the pinned URL (credentials are intentionally not exposed).
