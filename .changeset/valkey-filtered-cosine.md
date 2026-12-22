---
'loopzero-storage-redis': patch
---

`RedisVectorStore` sends every vector to the engine at unit length. On Valkey, a query with a `filter` scored the vectors as given, so a query or a record longer than 1 got a score above the cosine similarity: 1.5314 where the cosine was 0.8753. Scores without a filter and every score on Redis were already right and do not change.
