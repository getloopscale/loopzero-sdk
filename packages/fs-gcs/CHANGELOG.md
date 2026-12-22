# loopzero-fs-gcs

## [Unreleased]

### Added

- `GcsFilesystem`, a `FilesystemBackend` whose files are objects under a name prefix of a Google Cloud Storage bucket. Writes with `expectedMtime` use `ifGenerationMatch`. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
