---
"loopzero-sdk": patch
---

`vectorIndexName` no longer keeps a name that ends in a 12 hex hash the way a mapped name does (#219). `"a/b"` maps to `a-b-c14cddc033f6`, and an index literally named `a-b-c14cddc033f6` was kept as it is, so the two shared one engine index. Such a name is now mapped too. An existing index whose name has that exact shape gets a new engine name and reads as empty until it is written again. It applies to every store that names its indexes with `vectorIndexName`: Qdrant, Chroma, OpenSearch, Elasticsearch and the LanceDB store of `loopzero-rag`. `vectorStoreConformanceCases` checks it.
