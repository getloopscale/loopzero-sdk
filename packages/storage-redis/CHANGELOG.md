# loopzero-storage-redis

## 0.1.0

### Minor Changes

- [`171fbbf`](https://github.com/getloopscale/loopzero-sdk/commit/171fbbf1ce8eded9397aaf0ce92b8933bdc247f8) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `RedisSessionStore`, a `SessionStore` over Redis or Valkey with an expiring single-writer lease and `forkRecords`, and `RedisVectorStore`, a `VectorStore` on the Redis query engine or Valkey Search with cosine scores and metadata filters.

### Patch Changes

- Updated dependencies [[`171fbbf`](https://github.com/getloopscale/loopzero-sdk/commit/171fbbf1ce8eded9397aaf0ce92b8933bdc247f8), [`a968f13`](https://github.com/getloopscale/loopzero-sdk/commit/a968f13a4969c4f8151ba62dcbae92b8b9636a83), [`248610b`](https://github.com/getloopscale/loopzero-sdk/commit/248610b5f95826deb9f554647b6c01f562aa9ba2), [`e571d39`](https://github.com/getloopscale/loopzero-sdk/commit/e571d39ff3263090aff4f6f6e773f84b706538c9)]:
  - loopzero-sdk@0.23.0

## [Unreleased]

### Added

- `RedisSessionStore`, a `SessionStore` over Redis or Valkey with an expiring single-writer lease and `forkRecords`, and `RedisVectorStore`, a `VectorStore` on the Redis query engine or Valkey Search with cosine scores and metadata filters. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))

### Fixed

- A filtered vector query on Valkey scores by cosine similarity whatever the length of the vectors. It returned 1.5314 where the cosine was 0.8753. ([#205](https://github.com/getloopscale/loopzero-sdk/issues/205))
