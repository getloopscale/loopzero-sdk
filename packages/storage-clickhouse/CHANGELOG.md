# loopzero-storage-clickhouse

## [Unreleased]

### Added

- `ClickHouseSessionStore`, a `SessionStore` over a ClickHouse table with batches ordered by the server's clock. It has no lease and no `forkRecords`. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
