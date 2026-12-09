---
'@zykeco/sync-protocol': minor
'@zykeco/data-api': minor
'@zykeco/sync-server': minor
---

State the 0.0 to 10.0 scale of the composite scores. The preference guidance told AI clients that Ready, Sleep and Load were 0-100 values, so they read a 7.4 as an integer score out of 100. The guidance now gives the real scale, and daily metrics for the composite scores, the Load parts and their baselines carry the new `valueType` `score_0_10`.
