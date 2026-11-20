---
"@getloopscale/loopzero-sdk": patch
---

Deprecate `@getloopscale/loopzero-sdk/server/errors-envelope` (`toEnvelope`, `fromEnvelope`, `LoopZeroErrorCode`, `LoopZeroErrorEnvelope`). It keeps working, and will be removed in the next major. Read `name`, `isRetryable` and `metadata` from the error to build your own envelope; loopzero apps get the envelope from `loopzero/server`.
