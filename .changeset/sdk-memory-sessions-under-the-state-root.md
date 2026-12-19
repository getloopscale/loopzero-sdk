---
"loopzero-sdk-memory": minor
---

The in-memory markdown provider now writes session summaries to `sessions/` under the SDK's memory root for the project, which is `~/.loopzero/projects/<encoded cwd>/memory` by default, instead of the project's `.loopzero/memory/sessions`. A run no longer creates `.loopzero/` in the project. For one minor version, recall still reads the old `.loopzero/memory/sessions` when the new directory does not exist.
