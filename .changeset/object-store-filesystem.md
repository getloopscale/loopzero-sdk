---
'loopzero-sdk': minor
---

`loopzero-sdk/filesystem` exports `ObjectStoreFilesystem`, a `FilesystemBackend` over a bucket of an object store. A backend for one store supplies an `ObjectStoreClient` of five calls; the path rules, directories as key prefixes, the millisecond time each write keeps in the object's metadata, conditional writes for `expectedMtime` and the typed errors come from the base.
