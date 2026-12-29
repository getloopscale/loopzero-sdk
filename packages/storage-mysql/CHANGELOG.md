# loopzero-storage-mysql

## 0.1.5

### Patch Changes

- Updated dependencies [[`09c27a8`](https://github.com/getloopscale/loopzero-sdk/commit/09c27a875d47c6c1b9c7ee73ecd3250bcd7f5974), [`a69fb42`](https://github.com/getloopscale/loopzero-sdk/commit/a69fb42716195c8d361e1f05c2912afab5b937f5)]:
  - loopzero-sdk@0.27.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`a185718`](https://github.com/getloopscale/loopzero-sdk/commit/a1857186756ae14fa854d847ac551c8ee685b859), [`8a7219b`](https://github.com/getloopscale/loopzero-sdk/commit/8a7219b3a16c1c5b52e2b988f19ed5187186dfca), [`70e56f2`](https://github.com/getloopscale/loopzero-sdk/commit/70e56f249baf47bf403f83eda512a02b0100347f)]:
  - loopzero-sdk@0.26.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`43b9692`](https://github.com/getloopscale/loopzero-sdk/commit/43b969257f956fd852cc8ec212a7a5393ca1a588)]:
  - loopzero-sdk@0.25.0

## 0.1.2

### Patch Changes

- [`46ca4fc`](https://github.com/getloopscale/loopzero-sdk/commit/46ca4fce8f602ac07a12d6915392aa7ecab8cb35) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `MysqlSessionStore` compares agent ids exactly ([#222](https://github.com/getloopscale/loopzero-sdk/issues/222)). The `agent_id` columns were text in `utf8mb4_bin`, which ignores trailing spaces, so `"x"` and `"x "` read and wrote one history. They are now `VARBINARY(2048)`, and tables created by 0.1.1 are converted on first use. `sessionStoreConformanceCases` checks that ids differing only by case or trailing spaces are different agents.

## 0.1.1

### Patch Changes

- Updated dependencies [[`4dbc600`](https://github.com/getloopscale/loopzero-sdk/commit/4dbc6005b8c9f24079341e3f75393163feec5cd2)]:
  - loopzero-sdk@0.24.0

## 0.1.0

### Minor Changes

- [`171fbbf`](https://github.com/getloopscale/loopzero-sdk/commit/171fbbf1ce8eded9397aaf0ce92b8933bdc247f8) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `MysqlSessionStore`, a `SessionStore` over MySQL 8 with a single-writer lease held as a named lock and `forkRecords`.

### Patch Changes

- Updated dependencies [[`171fbbf`](https://github.com/getloopscale/loopzero-sdk/commit/171fbbf1ce8eded9397aaf0ce92b8933bdc247f8), [`a968f13`](https://github.com/getloopscale/loopzero-sdk/commit/a968f13a4969c4f8151ba62dcbae92b8b9636a83), [`248610b`](https://github.com/getloopscale/loopzero-sdk/commit/248610b5f95826deb9f554647b6c01f562aa9ba2), [`e571d39`](https://github.com/getloopscale/loopzero-sdk/commit/e571d39ff3263090aff4f6f6e773f84b706538c9)]:
  - loopzero-sdk@0.23.0

## [Unreleased]

### Added

- `MysqlSessionStore`, a `SessionStore` over MySQL 8 with a single-writer lease held as a named lock and `forkRecords`. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
