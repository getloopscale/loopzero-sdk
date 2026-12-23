---
"loopzero-sdk": patch
---

`loopzero-sdk` now accepts `@lancedb/lancedb` 0.30 and later as its optional peer, in place of only 0.30.x (#232). With `^0.30.0`, `npm install loopzero-sdk @lancedb/lancedb@0.42.1` failed with ERESOLVE, and installing `@lancedb/lancedb` without a version next to the SDK picked 0.30.0.
