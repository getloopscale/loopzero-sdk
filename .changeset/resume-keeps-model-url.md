---
"loopzero-sdk": patch
---

A local agent reopened by another process with `Agent.resume` now keeps the model `url`, `params`, `serviceTier` and `contextWindow` it was created with. The registry kept only the model id, so an agent on a self-hosted or local server sent its turns to the default provider for that id after a restart. Userinfo in the `url` is not persisted (#236).
