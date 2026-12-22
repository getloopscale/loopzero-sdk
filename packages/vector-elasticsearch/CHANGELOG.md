# loopzero-vector-elasticsearch

## [Unreleased]

### Added

- `ElasticsearchVectorStore`, a `VectorStore` whose indexes are Elasticsearch indexes with a float HNSW `dense_vector` field on cosine similarity, with metadata filters inside the kNN search. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
