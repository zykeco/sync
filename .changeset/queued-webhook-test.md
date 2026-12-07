---
'@zykeco/data-api': minor
---

`POST /v1/webhooks/{id}/test` now queues the `webhook.test` delivery and answers `202` with the pending delivery, instead of sending it inside the request and answering `200` after the attempt. The server's delivery worker sends it on its next tick, like every other delivery, so the request no longer sends or awaits its own delivery. The answer is built inside the send gate, so it is always the accepted, pending delivery. Read the outcome from the delivery log. The README notes that webhooks are a Zyke Cloud feature, not mounted by the self-hosted server.
