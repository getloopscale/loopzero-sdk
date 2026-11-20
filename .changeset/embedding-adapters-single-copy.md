---
"@getloopscale/loopzero-sdk": patch
"@getloopscale/loopzero-sdk-memory": patch
---

The ten embedding provider adapters now live only in `@getloopscale/loopzero-sdk`; `@getloopscale/loopzero-sdk-memory` re-exports them from `@getloopscale/loopzero-sdk/internal/memory-adapters`, so an adapter fix no longer has to be applied twice.
