---
"loopzero-storage-postgres": minor
---

`PostgresMemory` searches vectors through a pgvector HNSW index instead of an exact scan. The index is built per embedding model and dimension when a store with that embedder opens, over `vector` up to 2,000 dimensions and `halfvec` up to 4,000; a larger dimension keeps the exact scan. Migration 2 of the memory vector family records the indexes in `memory_vector_indexes`. With pgvector 0.8 or newer a recall narrowed to one user keeps scanning until it fills its limit. New options: `vectorIndex: "exact"` turns the index off, and `efSearch` (default 100) sets the candidate list per search. `status()` reports `vectorIndex` as `"hnsw"`, `"exact"` or `"none"`. The tenant filter of every memory query is now written as `=` or `IS NULL` instead of `IS NOT DISTINCT FROM`, because the planner had no estimate for the latter and scanned every fact of a large scope instead of using the index.
