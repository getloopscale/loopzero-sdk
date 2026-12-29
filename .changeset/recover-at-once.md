---
"loopzero-sdk": patch
---

`createFileAgentRunLeases(dir, { singleProcess: true })` recovers a turn as soon as the server is back. Without it, a turn cut by a crash waits until the lease of the killed process runs out, 30 seconds by default, and a new message in that conversation is refused meanwhile. Set it only where one process at a time uses the directory.
