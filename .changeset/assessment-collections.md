---
'@zykeco/sync-protocol': minor
'@zykeco/data-api': minor
'@zykeco/sync-server': minor
---

The weekly Assessment syncs and reads. Two new collections: `assessment_snapshots` (one row per Monday, id = `weekStartIsoDate`, with the score from -5.0 to +5.0, the scores of the last 4 weeks and the weeks before them, band, trend and the calibration flag) and `assessment_metrics` (one row per metric and Monday, id = `<metricKey>:<weekStartIsoDate>`, with raw values, ratings, coverage, method, confidence, weight and the reference anchors in force that week). `@zykeco/sync-protocol` adds the open payload schemas, the read-side narrowing `readAssessmentSnapshot` and `readAssessmentMetric`, `assessmentMetricRecordId`, the band, trend, domain and direction vocabularies, and an Assessment line in the score guidance of `renderPreferenceInstructions` (hiding the Ready Score never hides it). `@zykeco/data-api` adds the REST resources `/v1/data/assessments` and `/v1/data/assessment-metrics` (ranges on `weekStartIsoDate`, a `metric` filter on the metrics) and `createMcpReader().listAssessments`. The self-hosted server adds the MCP tool `list_assessments`: snapshots newest first, each with its metric rows nested unless `includeMetrics` is false, filtered by `from`/`to` (inclusive), 26 by default and at most 200.
