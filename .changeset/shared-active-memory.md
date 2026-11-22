---
"@getloopscale/loopzero-sdk": patch
"@getloopscale/loopzero-sdk-memory": patch
---

`@getloopscale/loopzero-sdk-memory` now re-exports `runActiveMemory` and the `memory_search` / `memory_get` tool factories from `@getloopscale/loopzero-sdk` instead of carrying copies, so a fix to one reaches users of the other. The SDK's recall and tool options now accept any index that has `search`.
