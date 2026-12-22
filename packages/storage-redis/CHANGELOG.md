# loopzero-storage-redis

## [Unreleased]

### Added

- `RedisSessionStore`, a `SessionStore` over Redis or Valkey with an expiring single-writer lease and `forkRecords`, and `RedisVectorStore`, a `VectorStore` on the Redis query engine or Valkey Search with cosine scores and metadata filters. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
