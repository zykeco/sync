---
'@zykeco/data-api': patch
---

`DATA_API_INDEXES` now also creates the heart rate minute index (`records_api_heart_rate_minute_idx`): the self-hosted server has no minute index of its own, so heart rate pages there sorted the whole window. Only the activities start index, which both servers share, is left to the servers.
