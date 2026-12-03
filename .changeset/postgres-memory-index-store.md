---
"loopzero-storage-postgres": minor
---

Add `PostgresMemoryIndexStore`, which keeps the SDK's memory index (`memory_search`, `Memory.openIndex`) in PostgreSQL instead of the SQLite file under the memory root. Pass it as `memory.index.store` or as `store` to `Memory.openIndex`, and no `.index/memory.sqlite` is created. Search returns what the SQLite index returns for the same files: keyword relevance is BM25 with the constants of SQLite FTS5, over tokens cut as FTS5 cuts them, and vectors are compared by L2 distance as sqlite-vec does. With an embedding, the store creates the `vector` extension and an HNSW index per embedding dimension (`vectorIndex: "exact"` turns it off, `efSearch` sets the candidate list). Each memory root keeps its own rows. Two new migration families, `memory_index` and `memory_index_vectors`, hold the tables; the index is derived from the markdown files and is not part of a backup.
