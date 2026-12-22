---
"loopzero-vector-qdrant": patch
"loopzero-vector-chroma": patch
"loopzero-vector-weaviate": patch
"loopzero-vector-opensearch": patch
"loopzero-vector-elasticsearch": patch
---

Engine failures reach the caller as `VectorStoreError` from `loopzero-sdk`, with the operation, the index, the engine error as `cause` and `isRetryable` for a connection failure, a timeout, a 429 or a 5xx. When the engine refuses part of a batch, `refusedIds` names the refused records and the message says the others were written. Before, the client errors came through as they were, or as a plain `Error`.

Qdrant, Chroma, OpenSearch and Elasticsearch take any index name. A name the engine takes is still used as it is, so existing data stays where it is; any other (upper case on OpenSearch and Elasticsearch, `:` or `/`, shorter than three characters on Chroma, non-ASCII) gets an engine-safe name with a hash of the whole name. A zero vector is refused with `ConfigurationError` before any request.
