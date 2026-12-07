---
'@zykeco/data-api': minor
---

Add the webhook management routes (`createWebhookRoutes`, `/v1/webhooks`): list, create, update, delete, rotate the secret, send a test, read the delivery log and retry a delivery, with the plan's scope rules for health data. Configuration changes cancel the deliveries queued under the old configuration and rebuild their range (`WebhookManagementStore.replaceEndpoint`). A server without a management store answers `405 managed_by_environment` to endpoint writes. The OpenAPI document lists the routes and the event bodies (top-level `webhooks`), and the conformance suite gains the webhook cases (`ConformanceHarness.webhooks`).
