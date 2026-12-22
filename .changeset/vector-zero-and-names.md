---
"loopzero-sdk": minor
"loopzero-rag": patch
"loopzero-storage-postgres": patch
---

A zero vector has no direction, so it has no cosine similarity. `checkVectorDimension` refuses it with `ConfigurationError` (code `vector_zero`), and every store refuses it the same way on `upsert`, before writing any record of the batch, and on `query`. On Redis it gave a `NaN` score, elsewhere a score of 0 or an untyped engine error. `vectorStoreConformanceCases` checks it, and checks that any string works as an index name and keeps its records apart.

New helpers for `VectorStore` backends: `vectorIndexName` keeps an index name the engine takes and maps any other to a safe name with a hash of the whole name; `VectorStoreError` (code `vector_store_failed`, with the operation, the index, the engine error as `cause`, `isRetryable`, and `refusedIds` for a batch refused in part), `vectorStoreCall` to wrap an engine call in it, and `isTransientFailure`.

The LanceDB store of `loopzero-rag` takes any index name: a name LanceDB refuses, such as one with `:` or `/`, gets a table named after it with a hash, inside the store's directory. It refused those names before.
