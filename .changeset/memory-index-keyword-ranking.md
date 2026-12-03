---
"loopzero-sdk": patch
---

Fix the keyword ranking of the memory index. FTS5 reports `bm25()` as a negative number, more negative meaning more relevant, and the index turned it into `textScore` as `1 / (1 + |bm25|)`, which gave the weakest match the highest score: a chunk that mentioned the query once in a long paragraph ranked above a chunk about the query. `textScore` is now `bm25 / (1 + bm25)` on the magnitude, so a stronger match scores higher, still between 0 and 1.
