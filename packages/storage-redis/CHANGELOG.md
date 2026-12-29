# loopzero-storage-redis

## 0.1.7

### Patch Changes

- Updated dependencies [[`09c27a8`](https://github.com/getloopscale/loopzero-sdk/commit/09c27a875d47c6c1b9c7ee73ecd3250bcd7f5974), [`a69fb42`](https://github.com/getloopscale/loopzero-sdk/commit/a69fb42716195c8d361e1f05c2912afab5b937f5)]:
  - loopzero-sdk@0.27.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`a185718`](https://github.com/getloopscale/loopzero-sdk/commit/a1857186756ae14fa854d847ac551c8ee685b859), [`8a7219b`](https://github.com/getloopscale/loopzero-sdk/commit/8a7219b3a16c1c5b52e2b988f19ed5187186dfca), [`70e56f2`](https://github.com/getloopscale/loopzero-sdk/commit/70e56f249baf47bf403f83eda512a02b0100347f)]:
  - loopzero-sdk@0.26.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`43b9692`](https://github.com/getloopscale/loopzero-sdk/commit/43b969257f956fd852cc8ec212a7a5393ca1a588)]:
  - loopzero-sdk@0.25.0

## 0.1.4

### Patch Changes

- [`9b2e591`](https://github.com/getloopscale/loopzero-sdk/commit/9b2e591942122b8ed6d96ec1809797341955432d) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - On Redis and MongoDB, `upsert` of a zero vector whose length does not match the index now rejects with `vector_dimension_mismatch`, as on every other store, in place of `vector_zero` ([#223](https://github.com/getloopscale/loopzero-sdk/issues/223)). The batch is now checked against the dimension the index already has before the zero check runs. `vectorStoreConformanceCases` checks the code of both `upsert` and `query` for that input.

## 0.1.3

### Patch Changes

- [`b9d65ff`](https://github.com/getloopscale/loopzero-sdk/commit/b9d65ffd9748faced7f5606e568195663b59abf9) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A first upsert that is refused, for vectors of mixed dimensions or a zero vector, no longer fixes the dimension of the index on Redis and MongoDB. Both stores recorded the dimension of the first vector before checking the batch, so the next valid batch of another dimension was refused. `vectorStoreConformanceCases` checks that a refused batch leaves the index as if it never ran.

## 0.1.2

### Patch Changes

- [`55d6075`](https://github.com/getloopscale/loopzero-sdk/commit/55d6075d5ac827cc647ead628938d42e04f1bc25) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `RedisStorageError.isRetryable` is true when the connection drops or times out. The client's error classes leave `name` as `"Error"`, so only a refused connection was marked retryable. A zero vector is refused with `ConfigurationError` instead of scoring `NaN`.
- Updated dependencies [[`4dbc600`](https://github.com/getloopscale/loopzero-sdk/commit/4dbc6005b8c9f24079341e3f75393163feec5cd2)]:
  - loopzero-sdk@0.24.0

## 0.1.1

### Patch Changes

- [`4ec61fd`](https://github.com/getloopscale/loopzero-sdk/commit/4ec61fd0bb46f98320b7b3ead586c973769c3853) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `RedisVectorStore` sends every vector to the engine at unit length. On Valkey, a query with a `filter` scored the vectors as given, so a query or a record longer than 1 got a score above the cosine similarity: 1.5314 where the cosine was 0.8753. Scores without a filter and every score on Redis were already right and do not change.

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

- `RedisVectorStore` refuses a zero vector with `ConfigurationError` instead of scoring `NaN`. ([#207](https://github.com/getloopscale/loopzero-sdk/issues/207))
- `RedisStorageError.isRetryable` is true when the connection drops or times out, not only when it is refused. ([#210](https://github.com/getloopscale/loopzero-sdk/issues/210))
- A filtered vector query on Valkey scores by cosine similarity whatever the length of the vectors. It returned 1.5314 where the cosine was 0.8753. ([#205](https://github.com/getloopscale/loopzero-sdk/issues/205))
