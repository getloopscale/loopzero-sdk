# loopzero-storage-mysql

## [Unreleased]

### Added

- `MysqlSessionStore`, a `SessionStore` over MySQL 8 with a single-writer lease held as a named lock and `forkRecords`. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
