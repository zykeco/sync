---
'@zykeco/data-api': patch
---

The conformance suite now covers a legacy integer-id Ready Score row (withheld from lists and the change feed while the score is hidden, its deletion emitted, unlike a text-keyed score deletion). `DATA_API_INDEXES` is unchanged: heart rate minutes and activities keep reading through the indexes both servers ship.
