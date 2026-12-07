---
'@zykeco/data-api': minor
---

Webhook core: Standard Webhooks signing and verification (`webhookHeaders`, `verifyWebhook`, `generateWebhookSecret`), the events (`records.changed`, `data.wiped`, `data.resync_required`, `webhook.test`) and their builders, the `WebhookStore` contract with an in-memory reference implementation, and `createWebhookEngine()`: dispatch from the change feed with a compare-and-swap commit, attempts on the retry schedule, epoch and revision checks before every attempt, and auto-disable after 5 days of failures.
