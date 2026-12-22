# loopzero-vector-elasticsearch

## 0.1.0

### Minor Changes

- [`e571d39`](https://github.com/getloopscale/loopzero-sdk/commit/e571d39ff3263090aff4f6f6e773f84b706538c9) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `ElasticsearchVectorStore`, a `VectorStore` whose indexes are Elasticsearch indexes with a float HNSW `dense_vector` field on cosine similarity, with metadata filters inside the kNN search.

### Patch Changes

- Updated dependencies [[`171fbbf`](https://github.com/getloopscale/loopzero-sdk/commit/171fbbf1ce8eded9397aaf0ce92b8933bdc247f8), [`a968f13`](https://github.com/getloopscale/loopzero-sdk/commit/a968f13a4969c4f8151ba62dcbae92b8b9636a83), [`248610b`](https://github.com/getloopscale/loopzero-sdk/commit/248610b5f95826deb9f554647b6c01f562aa9ba2), [`e571d39`](https://github.com/getloopscale/loopzero-sdk/commit/e571d39ff3263090aff4f6f6e773f84b706538c9)]:
  - loopzero-sdk@0.23.0

## [Unreleased]

### Added

- `ElasticsearchVectorStore`, a `VectorStore` whose indexes are Elasticsearch indexes with a float HNSW `dense_vector` field on cosine similarity, with metadata filters inside the kNN search. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))

### Changed

- Engine failures are `VectorStoreError` from `loopzero-sdk`, with the engine error as `cause`, `isRetryable`, and `refusedIds` when a batch is refused in part. ([#209](https://github.com/getloopscale/loopzero-sdk/issues/209))

### Fixed

- A zero vector is refused with `ConfigurationError` before any request. ([#207](https://github.com/getloopscale/loopzero-sdk/issues/207))
- Any index name works: one Elasticsearch refuses gets an engine-safe name with a hash of the whole name, and a name it takes is used as before. ([#208](https://github.com/getloopscale/loopzero-sdk/issues/208))
