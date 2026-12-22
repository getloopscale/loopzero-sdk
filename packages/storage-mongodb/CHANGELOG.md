# loopzero-storage-mongodb

## [Unreleased]

### Added

- `MongoSessionStore`, a `SessionStore` over MongoDB with an expiring single-writer lease and `forkRecords`, and `MongoVectorStore`, a `VectorStore` with exact cosine search computed by the server. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
