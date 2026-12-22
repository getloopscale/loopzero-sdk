# loopzero-fs-s3

## [Unreleased]

### Added

- `S3Filesystem`, a `FilesystemBackend` whose files are objects under a key prefix of an S3 bucket, on AWS or an S3-compatible server. Writes with `expectedMtime` use S3 conditional writes (`If-Match`). ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
