---
'@zykeco/sync-protocol': patch
'@zykeco/data-api': patch
'@zykeco/sync-server': patch
---

Tell AI clients how a stored score maps to the app. Ready, Sleep and Load, and the Load parts, are stored at ten times the value the app shows (71 is shown as 7.1), so clients quoted them as integers out of 100. The new `SCORE_SCALE_NOTE` says to divide by 10 and give one decimal; the `numbers` guidance, the score-carrying tool descriptions of the self-hosted server and the REST schema descriptions carry it. The `wording` and `hide` modes now say "never the numeric value".
