---
'loopzero-fs-s3': minor
---

`S3Filesystem`, a `FilesystemBackend` whose files are objects under a key prefix of an S3 bucket, on AWS or an S3-compatible server. Writes with `expectedMtime` use S3 conditional writes (`If-Match`).
