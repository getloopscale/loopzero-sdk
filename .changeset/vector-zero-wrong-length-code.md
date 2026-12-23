---
"loopzero-sdk": patch
"loopzero-storage-redis": patch
"loopzero-storage-mongodb": patch
---

On Redis and MongoDB, `upsert` of a zero vector whose length does not match the index now rejects with `vector_dimension_mismatch`, as on every other store, in place of `vector_zero` (#223). The batch is now checked against the dimension the index already has before the zero check runs. `vectorStoreConformanceCases` checks the code of both `upsert` and `query` for that input.
