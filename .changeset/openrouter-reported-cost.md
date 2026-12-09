---
"loopzero-sdk": minor
---

A run on OpenRouter is priced from the cost OpenRouter reports on each response (`usage.cost`), so `cost.status` is `actual` with `source: "openrouter_api"` and a run on a model the price snapshot lacks is no longer `unpriced` ([getloopscale/loopzero#57](https://github.com/getloopscale/loopzero/issues/57)). The reported figure is used only when every request of the run reported one; otherwise the run falls back to the snapshot as before. A negative or non-numeric cost is ignored.
