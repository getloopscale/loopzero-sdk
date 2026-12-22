---
"loopzero-sdk": patch
"loopzero-storage-redis": patch
"loopzero-storage-mongodb": patch
---

A first upsert that is refused, for vectors of mixed dimensions or a zero vector, no longer fixes the dimension of the index on Redis and MongoDB. Both stores recorded the dimension of the first vector before checking the batch, so the next valid batch of another dimension was refused. `vectorStoreConformanceCases` checks that a refused batch leaves the index as if it never ran.
