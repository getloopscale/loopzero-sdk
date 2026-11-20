---
"@getloopscale/loopzero-sdk": major
---

Remove two surfaces that were never meant for consumers.

- `__resetSnapshotStoresForTests` is no longer exported from `@getloopscale/loopzero-sdk/workflow`. It was a test-only helper with no supported use; there is no replacement. Create workflows with unique ids instead of resetting the shared snapshot store.
- The deprecated `@getloopscale/loopzero-sdk/internal/persistence` subpath is removed. Import `atomicWriteJson`, `atomicWriteText`, `replaceFileAtomic`, `withCwdMutex`, `withFileLock`, `sanitizeFts5Query`, `PersistenceSchema` and the other supported primitives from `@getloopscale/loopzero-sdk/persistence`. Internal-only primitives (`createExclusive`, `casUpdate`, `getLoopZeroHome`, `containsCjk` and similar) have no public replacement.
