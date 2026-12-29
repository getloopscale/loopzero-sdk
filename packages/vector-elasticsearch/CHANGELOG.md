# loopzero-vector-elasticsearch

## 0.1.4

### Patch Changes

- Updated dependencies [[`09c27a8`](https://github.com/getloopscale/loopzero-sdk/commit/09c27a875d47c6c1b9c7ee73ecd3250bcd7f5974), [`a69fb42`](https://github.com/getloopscale/loopzero-sdk/commit/a69fb42716195c8d361e1f05c2912afab5b937f5)]:
  - loopzero-sdk@0.27.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`a185718`](https://github.com/getloopscale/loopzero-sdk/commit/a1857186756ae14fa854d847ac551c8ee685b859), [`8a7219b`](https://github.com/getloopscale/loopzero-sdk/commit/8a7219b3a16c1c5b52e2b988f19ed5187186dfca), [`70e56f2`](https://github.com/getloopscale/loopzero-sdk/commit/70e56f249baf47bf403f83eda512a02b0100347f)]:
  - loopzero-sdk@0.26.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`43b9692`](https://github.com/getloopscale/loopzero-sdk/commit/43b969257f956fd852cc8ec212a7a5393ca1a588)]:
  - loopzero-sdk@0.25.0

## 0.1.1

### Patch Changes

- [`4dbc600`](https://github.com/getloopscale/loopzero-sdk/commit/4dbc6005b8c9f24079341e3f75393163feec5cd2) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Engine failures reach the caller as `VectorStoreError` from `loopzero-sdk`, with the operation, the index, the engine error as `cause` and `isRetryable` for a connection failure, a timeout, a 429 or a 5xx. When the engine refuses part of a batch, `refusedIds` names the refused records and the message says the others were written. Before, the client errors came through as they were, or as a plain `Error`.
  
  Qdrant, Chroma, OpenSearch and Elasticsearch take any index name. A name the engine takes is still used as it is, so existing data stays where it is; any other (upper case on OpenSearch and Elasticsearch, `:` or `/`, shorter than three characters on Chroma, non-ASCII) gets an engine-safe name with a hash of the whole name. A zero vector is refused with `ConfigurationError` before any request.
- Updated dependencies [[`4dbc600`](https://github.com/getloopscale/loopzero-sdk/commit/4dbc6005b8c9f24079341e3f75393163feec5cd2)]:
  - loopzero-sdk@0.24.0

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
