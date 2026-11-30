---
"loopzero-sdk": patch
---

`Agent.compact` sends the provider the model id without the prefix that names that provider. Before, an id such as `openrouter/google/gemini-2.5-flash-lite` went out whole, the provider answered 400 and the compaction failed.
