---
"loopzero-sdk": patch
---

`ObjectStoreFilesystem`, under the S3, GCS and Azure Blob filesystems, refuses a write to a path that is a directory, or under a path that is a file, with `FilesystemError`, as `LocalFilesystem` does (#211). It wrote the object, leaving one name that was a file and a directory at once. `rename` checks its target the same way. `filesystemBackendConformanceCases` checks both. The check and the write are two calls, so a concurrent writer can still put a key between them.
