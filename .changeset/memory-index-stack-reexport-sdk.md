---
"@getloopscale/loopzero-sdk": patch
---

Export `IndexManager`, its backend dispatch, `LanceIndex`, `LanceMemoryAdapter` and the two migrations (`migrateSqliteToLance`, `migrateLegacyJson`) from `@getloopscale/loopzero-sdk/internal/memory-store` so `@getloopscale/loopzero-sdk-memory` can re-export them instead of copying them.
