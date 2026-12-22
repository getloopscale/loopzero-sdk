# loopzero-storage-dynamodb

## [Unreleased]

### Added

- `DynamoSessionStore`, a `SessionStore` over one DynamoDB table, with batches of any size seen whole or not at all, an expiring single-writer lease and `forkRecords`. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
