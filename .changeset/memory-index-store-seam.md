---
"loopzero-sdk": minor
---

Add a storage seam for the memory index. `memory.index.store` (and `store` on `Memory.openIndex`) takes a `MemoryIndexStore`, and the index keeps its chunks, keyword index and vectors there instead of in `<memory root>/.index/memory.sqlite`, which is then never created. Corpus walk, scoring, hybrid blending and the CJK fallback stay in the SDK, so every store ranks the same way. `addMemoryFact` and `removeMemoryFact` keep the store current when their settings carry `index.store`. A store given together with `filePath` or `backend: "lance"` is refused with `ConfigurationError` code `memory_index_store_conflict`. The new types `MemoryIndexStore`, `MemoryIndexSession` and their row shapes are exported from `loopzero-sdk`, and so are `MemoryIndexHandle` and `OpenMemoryIndexOptions`, the result and options of `Memory.openIndex`, which were documented as public but could not be imported.
