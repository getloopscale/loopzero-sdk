# loopzero-fs-azure-blob

## [Unreleased]

### Added

- `AzureBlobFilesystem`, a `FilesystemBackend` whose files are blobs under a name prefix of an Azure Blob Storage container. Writes with `expectedMtime` use `If-Match`. ([#202](https://github.com/getloopscale/loopzero-sdk/issues/202))
