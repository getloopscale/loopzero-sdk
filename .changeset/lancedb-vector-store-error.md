---
"loopzero-rag": patch
---

The LanceDB store reports an engine failure as `VectorStoreError` (backend `lancedb`, with the operation, the index and the engine error as `cause`), as the other vector stores do. It threw LanceDB's own error before.
